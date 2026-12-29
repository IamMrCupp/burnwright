//! The buffer's SHA-256 (issue #243): `hash_buffer` takes the bytes in the
//! buffer as its request body, the way `inspect_buffer` does, and answers
//! with the hash `shasum -a 256` gives for the same bytes.
//!
//! It's done here and not in the webview: `crypto.subtle` is only there on
//! pages the webview counts as secure, and that isn't the same on all three
//! systems.

use tauri::ipc::Request;

use crate::commands::CommandResult;
use crate::inspect_commands::{invalid_input, request_bytes};

/// The SHA-256 of the request's body, as 64 lowercase hex digits. Touches no
/// device, so it runs beside anything.
#[tauri::command]
pub async fn hash_buffer(request: Request<'_>) -> CommandResult<String> {
    let data = request_bytes(&request, "hash_buffer")?;
    tauri::async_runtime::spawn_blocking(move || engine::sha256_hex(&data))
        .await
        .map_err(|e| invalid_input(&format!("the hash didn't finish: {e}")))
}

#[cfg(test)]
mod tests {
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
    use tauri::webview::InvokeRequest;

    /// `invoke("hash_buffer", body)`, on Tauri's mock runtime.
    fn hash(body: InvokeBody) -> Result<String, serde_json::Value> {
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![crate::hash_commands::hash_buffer])
            .build(mock_context(noop_assets()))
            .expect("the mock app builds");
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("the mock window builds");
        get_ipc_response(
            &webview,
            InvokeRequest {
                cmd: "hash_buffer".into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body,
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<String>().unwrap())
    }

    /// SHA-256 of "abc", from FIPS 180-2.
    const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn the_bytes_sent_are_the_bytes_hashed() {
        assert_eq!(hash(InvokeBody::Raw(b"abc".to_vec())).unwrap(), ABC);
    }

    #[test]
    fn bytes_that_arrive_as_a_json_array_hash_the_same() {
        assert_eq!(
            hash(InvokeBody::Json(serde_json::json!([97, 98, 99]))).unwrap(),
            ABC
        );
    }

    #[test]
    fn a_body_that_isnt_bytes_is_refused() {
        let err = hash(InvokeBody::Json(serde_json::json!({ "data": "abc" }))).unwrap_err();
        assert_eq!(err["kind"], "invalid_input");
    }
}
