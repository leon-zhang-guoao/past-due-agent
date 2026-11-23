//! Executable checks for the image's shared dependency baseline.
use clap::Parser;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Order {
    pub id: String,
    pub amount: u32,
}

#[derive(Parser)]
pub struct Options {
    #[arg(long)]
    pub order: String,
}

#[derive(Debug, thiserror::Error)]
#[error("invalid order id: {0}")]
pub struct InvalidOrder(pub String);

pub fn validate(order: &Order) -> Result<(), InvalidOrder> {
    if regex::Regex::new(r"^ORD-[0-9]+$").expect("fixed regex").is_match(&order.id) {
        Ok(())
    } else {
        Err(InvalidOrder(order.id.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context;
    use std::io::{Read, Write};
    use std::time::Duration;

    #[test]
    fn cli_json_csv_and_temporary_files() -> anyhow::Result<()> {
        let options = Options::try_parse_from(["check", "--order", "ORD-42"])?;
        let order = Order { id: options.order, amount: 100 };
        validate(&order).context("validate order")?;
        let encoded = serde_json::to_string(&order)?;
        assert_eq!(serde_json::from_str::<Order>(&encoded)?, order);
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("orders.csv");
        let mut writer = csv::Writer::from_path(&path)?;
        writer.serialize(&order)?;
        writer.flush()?;
        let rows = csv::Reader::from_path(path)?.deserialize::<Order>().collect::<Result<Vec<_>, _>>()?;
        assert_eq!(rows, vec![order]);
        let error = validate(&Order { id: "invalid".into(), amount: 0 }).unwrap_err();
        assert_eq!(error.to_string(), "invalid order id: invalid");
        let contextual = anyhow::Error::new(error).context("order import");
        assert!(format!("{contextual:#}").contains("invalid order id"));
        let subscriber = tracing_subscriber::fmt().with_writer(std::io::sink).finish();
        tracing::subscriber::with_default(subscriber, || tracing::info!(rows = 1, "CSV verified"));
        Ok(())
    }

    #[tokio::test]
    async fn async_http_json_on_loopback() -> anyhow::Result<()> {
        // No external service, credentials or outbound access is needed.
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        listener.set_nonblocking(true)?;
        let address = listener.local_addr()?;
        let server = std::thread::spawn(move || -> std::io::Result<()> {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock && std::time::Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(e) => return Err(e),
                }
            };
            stream.set_nonblocking(false)?;
            stream.set_read_timeout(Some(Duration::from_secs(5)))?;
            let mut request = [0; 4096];
            assert!(stream.read(&mut request)? > 0);
            let body = r#"{"id":"ORD-42","amount":100}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body)?;
            Ok(())
        });
        let result = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).build()?
            .get(format!("http://{address}/order")).send().await;
        server.join().expect("HTTP server thread")?;
        let order = result?.error_for_status()?.json::<Order>().await?;
        validate(&order)?;
        assert_eq!(order.amount, 100);
        tokio::time::timeout(Duration::from_secs(1), tokio::spawn(async { 42 })).await??;
        Ok(())
    }
}
