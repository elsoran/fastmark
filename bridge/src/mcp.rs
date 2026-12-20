//! Stateless Streamable HTTP MCP endpoint (`POST mcp`, JSON responses).
//! Mirrors the agent HTTP API as MCP tools (ARCHITECTURE.md: Agent interface).

use crate::agentapi::{MAX_WAIT, Server, op_error};
use crate::markdown::{images_for, instructions, page};
use axum::http::{Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Deserialize)]
struct RpcRequest {
    #[serde(default)]
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

fn rpc_ok(id: Value, result: Value) -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        }))
        .unwrap_or_default(),
    )
        .into_response()
}

fn rpc_err(id: Value, code: i32, message: &str) -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message },
        }))
        .unwrap_or_default(),
    )
        .into_response()
}

fn tool_text(text: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": text.into() }]
    })
}

fn tool_err_msg(msg: &str) -> Value {
    json!({
        "isError": true,
        "content": [{ "type": "text", "text": msg }]
    })
}

pub async fn handle(
    srv: Arc<Server>,
    site: Option<&str>,
    method: Method,
    body: Vec<u8>,
) -> Response {
    if method == Method::DELETE {
        return StatusCode::NO_CONTENT.into_response();
    }
    if method != Method::POST {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            [(header::CONTENT_TYPE, "application/json")],
            r#"{"error":"use POST"}"#,
        )
            .into_response();
    }

    let req: RpcRequest = match serde_json::from_slice(&body) {
        Ok(r) => r,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                [(header::CONTENT_TYPE, "application/json")],
                r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"parse error"}}"#,
            )
                .into_response();
        }
    };

    // Notifications (no id) get 202 Accepted per MCP Streamable HTTP spec.
    let Some(id) = req.id else {
        return StatusCode::ACCEPTED.into_response();
    };

    let allow_ask = srv.sess.settings().allow_questions;
    match req.method.as_str() {
        "initialize" => {
            let protocol_version = req
                .params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("2025-03-26");
            rpc_ok(
                id,
                json!({
                    "protocolVersion": protocol_version,
                    "capabilities": { "tools": {} },
                    "serverInfo": {
                        "name": "fastmark",
                        "version": crate::VERSION,
                    },
                    "instructions": instructions(allow_ask),
                }),
            )
        }
        "ping" => rpc_ok(id, json!({})),
        "tools/list" => {
            let mut tools = Vec::new();
            if allow_ask {
                tools.push(json!({
                    "name": "ask",
                    "description": "Ask the reviewer a question about an item, then call wait for the answer.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "item id" },
                            "question": { "type": "string" },
                            "choices": { "type": "array", "items": { "type": "string" }, "description": "optional, max 4; put recommended option first" }
                        },
                        "required": ["id", "question"]
                    }
                }));
            }
            tools.extend([
                json!({
                    "name": "claim",
                    "description": "Claim an item before working on it.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "item id" }
                        },
                        "required": ["id"]
                    }
                }),
                json!({
                    "name": "errors",
                    "description": "Recent browser errors for a page.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "url": { "type": "string", "description": "page url" }
                        },
                        "required": ["url"]
                    }
                }),
                json!({
                    "name": "get_feedback",
                    "description": "Item details with screenshots.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "item id" },
                            "full": { "type": "boolean", "description": "include rect, doc/scroll size, computed styles, outerHTML, ancestors, and full viewport image" }
                        },
                        "required": ["id"]
                    }
                }),
                json!({
                    "name": "list_feedback",
                    "description": "The session's index: open items and how to work on them.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {}
                    }
                }),
                json!({
                    "name": "resolve",
                    "description": "Resolve an item with a 1–2 sentence summary.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "item id" },
                            "summary": { "type": "string", "description": "1–2 sentences" },
                            "files": { "type": "array", "items": { "type": "string" } }
                        },
                        "required": ["id", "summary"]
                    }
                }),
                json!({
                    "name": "wait",
                    "description": "Wait up to 45 s for new items and reviewer replies.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "timeout": { "type": "integer", "description": "seconds, max 45" },
                            "since": { "type": "integer", "description": "cursor from a previous wait, to get its updates again" }
                        }
                    }
                }),
            ]);
            rpc_ok(id, json!({ "tools": tools }))
        }
        "tools/call" => {
            let name = req.params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let res = call_tool(&srv, site, allow_ask, name, args).await;
            rpc_ok(id, res)
        }
        _ => rpc_err(id, -32601, "method not found"),
    }
}

async fn call_tool(
    srv: &Server,
    site: Option<&str>,
    allow_ask: bool,
    name: &str,
    args: Value,
) -> Value {
    match name {
        "list_feedback" => match srv.index_text_for(site) {
            Ok(t) => {
                srv.sess.mark_index_read_site(site);
                tool_text(t)
            }
            Err(_) => tool_err_msg("internal error"),
        },
        "get_feedback" => {
            let id = args.get("id").and_then(Value::as_str).unwrap_or("");
            let full = args.get("full").and_then(Value::as_bool).unwrap_or(false);
            match srv.item_text_for(site, id, full) {
                Ok((it, t)) => {
                    let mut content = vec![json!({ "type": "text", "text": t })];
                    for sc in images_for(&it, full) {
                        if let Ok(p) = srv.image_path(&it, &sc.role)
                            && let Ok(data) = fs::read(p)
                        {
                            content.push(json!({
                                "type": "image",
                                "data": STANDARD.encode(data),
                                "mimeType": "image/png",
                            }));
                        }
                    }
                    json!({ "content": content })
                }
                Err(_) => tool_err_msg("no such item"),
            }
        }
        "claim" => {
            let id = args.get("id").and_then(Value::as_str).unwrap_or("");
            if let Err(e) = srv.check_site(site, id) {
                return tool_err_msg(op_error(&e).1);
            }
            match srv.sess.claim(id) {
                Ok(it) => tool_text(format!("status: {}", it.status)),
                Err(e) => tool_err_msg(op_error(&e).1),
            }
        }
        "ask" => {
            if !allow_ask {
                return tool_err_msg("questions are turned off");
            }
            let id = args.get("id").and_then(Value::as_str).unwrap_or("");
            if let Err(e) = srv.check_site(site, id) {
                return tool_err_msg(op_error(&e).1);
            }
            let question = args.get("question").and_then(Value::as_str).unwrap_or("");
            let choices: Vec<String> = args
                .get("choices")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(ToOwned::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            match srv.sess.ask(id, question, &choices, "") {
                Ok(it) => tool_text(format!("status: {}", it.status)),
                Err(e) => tool_err_msg(op_error(&e).1),
            }
        }
        "wait" => {
            let since = args
                .get("since")
                .and_then(Value::as_i64)
                .filter(|&v| v >= 0)
                .unwrap_or(-1);
            let timeout = match args.get("timeout") {
                None | Some(Value::Null) => MAX_WAIT,
                Some(v) => match v.as_i64() {
                    Some(n) if n >= 0 => Duration::from_secs(n as u64).min(MAX_WAIT),
                    _ => return tool_err_msg("timeout must be seconds"),
                },
            };
            let res = srv.wait_for(site, timeout, since).await;
            if srv.ended() {
                return tool_text("The review session ended; this link no longer works.");
            }
            let cursor = format!("cursor: {}\n", res.cursor);
            if res.items.is_empty() && res.replies.is_empty() {
                return tool_text(format!("Nothing new.\n{cursor}"));
            }
            let mut out = String::new();
            for it in &res.items {
                out.push_str(&format!(
                    "item {} · {} · {} · {} ({})\n",
                    it.id, it.kind, it.path, it.comment, it.status
                ));
            }
            for r in &res.replies {
                if !r.question.is_empty() {
                    out.push_str(&format!(
                        "answer on {} to \"{}\": {}\n",
                        r.id, r.question, r.reply
                    ));
                } else {
                    out.push_str(&format!("note on {}: {}\n", r.id, r.reply));
                }
            }
            out.push_str(&cursor);
            tool_text(out)
        }
        "resolve" => {
            let id = args.get("id").and_then(Value::as_str).unwrap_or("");
            if let Err(e) = srv.check_site(site, id) {
                return tool_err_msg(op_error(&e).1);
            }
            let summary = args.get("summary").and_then(Value::as_str).unwrap_or("");
            let files: Vec<String> = args
                .get("files")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(ToOwned::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            match srv.sess.resolve(id, summary, &files, "") {
                Ok(it) => tool_text(format!("status: {}", it.status)),
                Err(e) => tool_err_msg(op_error(&e).1),
            }
        }
        "errors" => {
            let u = args.get("url").and_then(Value::as_str).unwrap_or("");
            if u.is_empty() {
                return tool_err_msg("url is required");
            }
            match srv.errors_for_site(site, u) {
                Ok(errs) if errs.is_empty() => tool_text("No recent errors for this page."),
                Ok(errs) => tool_text(page(&errs.join("\n"), 8000)),
                Err(_) => tool_err_msg("internal error"),
            }
        }
        _ => tool_err_msg("unknown tool"),
    }
}
