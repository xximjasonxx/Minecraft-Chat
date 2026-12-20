use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};

const MAX_MESSAGE_BYTES: usize = 16 * 1024;
const VERSION: &str = "0.1.0";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    action: String,
}

#[derive(Serialize)]
struct Response {
    connected: bool,
    version: &'static str,
    read_only: bool,
    capabilities: &'static [&'static str],
    installation_enabled: bool,
    disabled_reason: &'static str,
    message: &'static str,
}

fn read_message<R: Read>(reader: &mut R) -> io::Result<Option<Vec<u8>>> {
    let mut length_bytes = [0_u8; 4];
    let mut first = [0_u8; 1];
    match reader.read(&mut first)? {
        0 => return Ok(None),
        1 => length_bytes[0] = first[0],
        _ => unreachable!(),
    }
    reader.read_exact(&mut length_bytes[1..])?;
    let length = u32::from_le_bytes(length_bytes) as usize;
    if length == 0 || length > MAX_MESSAGE_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Native message size is invalid."));
    }
    let mut payload = vec![0_u8; length];
    reader.read_exact(&mut payload)?;
    Ok(Some(payload))
}

fn write_message<W: Write, T: Serialize>(writer: &mut W, value: &T) -> io::Result<()> {
    let payload = serde_json::to_vec(value)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Unable to encode response."))?;
    if payload.len() > MAX_MESSAGE_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Native response is too large."));
    }
    writer.write_all(&(payload.len() as u32).to_le_bytes())?;
    writer.write_all(&payload)?;
    writer.flush()
}

fn response(action: &str) -> Response {
    if action == "status" {
        Response {
            connected: true,
            version: VERSION,
            read_only: true,
            capabilities: &["status"],
            installation_enabled: false,
            disabled_reason: "Device-bound approval, artifact verification, path confinement, and rollback are not configured.",
            message: "Read-only helper connected. File operations are disabled.",
        }
    } else {
        Response {
            connected: false,
            version: VERSION,
            read_only: true,
            capabilities: &["status"],
            installation_enabled: false,
            disabled_reason: "Only the read-only status action is supported.",
            message: "Unsupported operation. File-changing actions are disabled.",
        }
    }
}

fn run() -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut input = stdin.lock();
    let mut output = stdout.lock();
    while let Some(payload) = read_message(&mut input)? {
        let reply = match serde_json::from_slice::<Request>(&payload) {
            Ok(request) => response(&request.action),
            Err(_) => Response {
                connected: false,
                version: VERSION,
                read_only: true,
                capabilities: &["status"],
                installation_enabled: false,
                disabled_reason: "Only the read-only status action is supported.",
                message: "Invalid request. File-changing actions are disabled.",
            },
        };
        write_message(&mut output, &reply)?;
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        let _ = writeln!(io::stderr(), "Blocktalk helper stopped: {error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_advertises_only_read_only_capability() {
        let value = serde_json::to_value(response("status")).unwrap();
        assert_eq!(value["connected"], true);
        assert_eq!(value["read_only"], true);
        assert_eq!(value["capabilities"], serde_json::json!(["status"]));
        assert_eq!(value["installation_enabled"], false);
    }

    #[test]
    fn install_action_is_rejected_without_enabling_filesystem_access() {
        let value = serde_json::to_value(response("install")).unwrap();
        assert_eq!(value["connected"], false);
        assert_eq!(value["read_only"], true);
        assert_eq!(value["installation_enabled"], false);
        assert_eq!(value["capabilities"], serde_json::json!(["status"]));
    }

    #[test]
    fn request_rejects_extra_path_or_authorization_fields() {
        let parsed = serde_json::from_slice::<Request>(
            br#"{"action":"status","path":"/home/player/.minecraft"}"#,
        );
        assert!(parsed.is_err());
    }

    #[test]
    fn native_message_size_is_bounded() {
        let mut zero_length = io::Cursor::new(0_u32.to_le_bytes());
        assert_eq!(read_message(&mut zero_length).unwrap_err().kind(), io::ErrorKind::InvalidData);

        let mut oversized = io::Cursor::new(((MAX_MESSAGE_BYTES + 1) as u32).to_le_bytes());
        assert_eq!(read_message(&mut oversized).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }
}
