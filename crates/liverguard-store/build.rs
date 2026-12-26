fn main() {
    println!("cargo:rerun-if-env-changed=LIVERGUARD_API_BASE_URL");

    let profile = std::env::var("PROFILE").unwrap_or_default();
    if profile == "release" {
        let url = std::env::var("LIVERGUARD_API_BASE_URL").unwrap_or_default();
        let trimmed = url.trim();
        if trimmed.is_empty() {
            panic!(
                "LIVERGUARD_API_BASE_URL must be set for release builds \
                 (configure the GitHub Actions repository variable LIVERGUARD_API_BASE_URL)."
            );
        }
        if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
            panic!(
                "LIVERGUARD_API_BASE_URL must start with http:// or https:// (got: {trimmed:?})"
            );
        }
    }
}
