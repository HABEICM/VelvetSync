use sync_server::start_embedded_server;
use tracing::info;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(7878);

    let mut handle = start_embedded_server(port)
        .await
        .expect("Failed to start VelvetSync server");

    info!(
        "Standalone VelvetSync server running on port {} (IPs: {:?})",
        handle.port, handle.local_ips
    );

    let _ = tokio::signal::ctrl_c().await;
    info!("Shutting down VelvetSync server...");
    handle.shutdown();
}
