//! The two Supabase services used: Auth (sign-in with an emailed code) and
//! the REST interface to the `matches` and `match_details` tables.

use reqwest::blocking::{Client as Http, RequestBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Not signed in, or the sign-in has run out. Sign in again in Settings.")]
    SignedOut,
    #[error("{0}")]
    Config(String),
    #[error("Could not reach the online history: {0}")]
    Network(String),
    #[error("The online history said: {message} (HTTP {status})")]
    Server { status: u16, message: String },
    #[error("{0}")]
    Other(String),
}

/// The Supabase project to use.
#[derive(Debug, Clone)]
pub struct Config {
    /// Project URL without a trailing slash, e.g. `https://abcd.supabase.co`.
    pub url: String,
    pub anon_key: String,
}

impl Config {
    /// Check and tidy what was typed in Settings.
    pub fn new(url: &str, anon_key: &str) -> Result<Config, Error> {
        let url = url.trim().trim_end_matches('/').to_string();
        let anon_key = anon_key.trim().to_string();
        let local = url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:");
        if url.is_empty() || anon_key.is_empty() {
            return Err(Error::Config("Enter the project URL and anon key in Settings first.".into()));
        }
        if !(url.starts_with("https://") || local) || url.contains(char::is_whitespace) || url[8..].contains('/') && !local {
            return Err(Error::Config("The project URL should look like https://abcd.supabase.co".into()));
        }
        Ok(Config { url, anon_key })
    }
}

/// A signed-in user. The refresh token changes every time it is used, so the
/// newest one must always be stored.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Session {
    pub email: String,
    pub user_id: String,
    pub access_token: String,
    pub refresh_token: String,
    /// Unix seconds when the access token stops working.
    pub expires_at: i64,
}

impl Session {
    /// True when the access token runs out within five minutes.
    pub fn expiring(&self, now: i64) -> bool {
        self.expires_at - now < 300
    }
}

pub struct Client {
    config: Config,
    http: Http,
}

#[derive(Deserialize)]
struct TokenReply {
    access_token: String,
    refresh_token: String,
    expires_in: Option<i64>,
    expires_at: Option<i64>,
    user: User,
}

#[derive(Deserialize)]
struct User {
    id: String,
    #[serde(default)]
    email: String,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

impl Client {
    pub fn new(config: Config) -> Result<Client, Error> {
        let http = Http::builder()
            .timeout(Duration::from_secs(60))
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| Error::Network(e.to_string()))?;
        Ok(Client { config, http })
    }

    fn post(&self, path: &str) -> RequestBuilder {
        self.http.post(format!("{}{path}", self.config.url)).header("apikey", &self.config.anon_key)
    }

    /// Email a sign-in link and code. New accounts are only created while
    /// sign-ups are allowed on the project (they are turned off after the
    /// first sign-in).
    pub fn send_code(&self, email: &str) -> Result<(), Error> {
        let email = email.trim();
        if !email.contains('@') {
            return Err(Error::Config("Enter your email address.".into()));
        }
        let reply = self.post("/auth/v1/otp").json(&json!({ "email": email, "create_user": true })).send();
        check(reply).map(|_| ())
    }

    /// Sign in with the code from the email.
    pub fn verify(&self, email: &str, code: &str) -> Result<Session, Error> {
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        if code.is_empty() {
            return Err(Error::Config("Enter the code from the email.".into()));
        }
        let reply = self.post("/auth/v1/verify").json(&json!({ "type": "email", "email": email.trim(), "token": code })).send();
        let body = check(reply)?;
        session_from(&body, email.trim())
    }

    /// Sign in with email and password (the password is set on the website,
    /// which signs in with the emailed link). The password is not kept.
    pub fn sign_in_password(&self, email: &str, password: &str) -> Result<Session, Error> {
        let email = email.trim();
        if !email.contains('@') || password.is_empty() {
            return Err(Error::Config("Enter your email and password.".into()));
        }
        let reply = self.post("/auth/v1/token?grant_type=password").json(&json!({ "email": email, "password": password })).send();
        match check(reply) {
            Ok(body) => session_from(&body, email),
            Err(Error::Server { status: 400, message }) if message.to_lowercase().contains("invalid login") => Err(Error::Config(
                "Wrong email or password. No password yet? Set one on the Riftclips website: Me > App password.".into(),
            )),
            Err(e) => Err(e),
        }
    }

    /// Swap the refresh token for a new access token (and refresh token).
    pub fn refresh(&self, session: &Session) -> Result<Session, Error> {
        let reply = self
            .post("/auth/v1/token?grant_type=refresh_token")
            .json(&json!({ "refresh_token": session.refresh_token }))
            .send();
        match check(reply) {
            Ok(body) => session_from(&body, &session.email),
            // A refresh token that was revoked, used up or belongs to a deleted user.
            Err(Error::Server { status: 400 | 401 | 403, .. }) => Err(Error::SignedOut),
            Err(e) => Err(e),
        }
    }

    /// Insert or replace rows of a table, matched on (user_id, id).
    pub fn upsert(&self, session: &Session, table: &str, rows: &[Value]) -> Result<(), Error> {
        if rows.is_empty() {
            return Ok(());
        }
        let reply = self
            .post(&format!("/rest/v1/{table}?on_conflict=user_id,id"))
            .bearer_auth(&session.access_token)
            .header("Prefer", "resolution=merge-duplicates,return=minimal")
            .json(&rows)
            .send();
        signed_in(check(reply)).map(|_| ())
    }

    /// Put a file in the project's private "clips" storage bucket at `path`
    /// ("<user id>/<clip id>.mp4"), replacing any file there.
    pub fn upload_file(&self, session: &Session, path: &str, bytes: Vec<u8>, content_type: &str) -> Result<(), Error> {
        let reply = self
            .http
            .post(format!("{}/storage/v1/object/clips/{path}", self.config.url))
            .header("apikey", &self.config.anon_key)
            .bearer_auth(&session.access_token)
            .header("x-upsert", "true")
            .header("Content-Type", content_type)
            .timeout(Duration::from_secs(300))
            .body(bytes)
            .send();
        signed_in(check(reply)).map(|_| ())
    }

    /// Remove files from the "clips" bucket.
    pub fn delete_files(&self, session: &Session, paths: &[String]) -> Result<(), Error> {
        if paths.is_empty() {
            return Ok(());
        }
        let reply = self
            .http
            .delete(format!("{}/storage/v1/object/clips", self.config.url))
            .header("apikey", &self.config.anon_key)
            .bearer_auth(&session.access_token)
            .json(&json!({ "prefixes": paths }))
            .send();
        signed_in(check(reply)).map(|_| ())
    }

    /// Delete rows of a table by id (rows of other users are out of reach).
    pub fn delete_rows(&self, session: &Session, table: &str, ids: &[i64]) -> Result<(), Error> {
        if ids.is_empty() {
            return Ok(());
        }
        let list: Vec<String> = ids.iter().map(|i| i.to_string()).collect();
        let reply = self
            .http
            .delete(format!("{}/rest/v1/{table}?id=in.({})", self.config.url, list.join(",")))
            .header("apikey", &self.config.anon_key)
            .bearer_auth(&session.access_token)
            .header("Prefer", "return=minimal")
            .send();
        signed_in(check(reply)).map(|_| ())
    }

    /// Delete matches (their details go with them).
    pub fn delete_matches(&self, session: &Session, ids: &[i64]) -> Result<(), Error> {
        if ids.is_empty() {
            return Ok(());
        }
        let list: Vec<String> = ids.iter().map(|i| i.to_string()).collect();
        let reply = self
            .http
            .delete(format!("{}/rest/v1/matches?id=in.({})", self.config.url, list.join(",")))
            .header("apikey", &self.config.anon_key)
            .bearer_auth(&session.access_token)
            .header("Prefer", "return=minimal")
            .send();
        signed_in(check(reply)).map(|_| ())
    }
}

/// A rejected access token means the sign-in is gone.
fn signed_in(r: Result<String, Error>) -> Result<String, Error> {
    match r {
        Err(Error::Server { status: 401, .. }) => Err(Error::SignedOut),
        other => other,
    }
}

fn session_from(body: &str, email: &str) -> Result<Session, Error> {
    let t: TokenReply = serde_json::from_str(body).map_err(|e| Error::Other(format!("Unexpected sign-in reply: {e}")))?;
    let expires_at = t.expires_at.unwrap_or_else(|| now() + t.expires_in.unwrap_or(3600));
    Ok(Session {
        email: if t.user.email.is_empty() { email.to_string() } else { t.user.email },
        user_id: t.user.id,
        access_token: t.access_token,
        refresh_token: t.refresh_token,
        expires_at,
    })
}

/// The body of a successful reply, or the server's own explanation.
fn check(reply: reqwest::Result<reqwest::blocking::Response>) -> Result<String, Error> {
    let reply = reply.map_err(|e| Error::Network(e.to_string()))?;
    let status = reply.status();
    let body = reply.text().map_err(|e| Error::Network(e.to_string()))?;
    if status.is_success() {
        return Ok(body);
    }
    Err(Error::Server { status: status.as_u16(), message: server_message(&body) })
}

/// Auth and REST explain errors under different names.
fn server_message(body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    for key in ["msg", "error_description", "message", "error"] {
        if let Some(text) = v.get(key).and_then(|m| m.as_str()) {
            return text.to_string();
        }
    }
    let short: String = body.chars().take(200).collect();
    if short.trim().is_empty() { "no details".into() } else { short }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_url_is_checked_and_tidied() {
        let c = Config::new(" https://abcd.supabase.co/ ", " key ").unwrap();
        assert_eq!(c.url, "https://abcd.supabase.co");
        assert_eq!(c.anon_key, "key");
        assert!(Config::new("http://abcd.supabase.co", "key").is_err());
        assert!(Config::new("https://abcd.supabase.co/rest/v1", "key").is_err());
        assert!(Config::new("https://abcd.supabase.co", "").is_err());
        assert!(Config::new("http://127.0.0.1:5000", "key").is_ok());
    }

    #[test]
    fn server_messages_are_found() {
        assert_eq!(server_message(r#"{"code":403,"error_code":"otp_expired","msg":"Token has expired or is invalid"}"#), "Token has expired or is invalid");
        assert_eq!(server_message(r#"{"error":"invalid_grant","error_description":"Invalid Refresh Token"}"#), "Invalid Refresh Token");
        assert_eq!(server_message(r#"{"code":"42501","message":"new row violates row-level security policy"}"#), "new row violates row-level security policy");
        assert_eq!(server_message(""), "no details");
    }
}
