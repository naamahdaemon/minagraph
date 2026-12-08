# MinaGraph for Android

The Android app is a Trusted Web Activity for `https://webapp.minagraph.com`.
It uses the existing package ID `com.minagraph.app` and targets Android API 36.

## Builds

The **Android build** workflow checks Android changes on pushes and pull
requests and makes a debug APK available in the run artifacts. Android builds
run in GitHub Actions with JDK 17, Gradle 8.13 and Android SDK 36.

## Signed releases

Configure these repository Actions secrets with the existing MinaGraph upload
key. Keep the keystore and its passwords outside Git.

| Secret | Value |
| --- | --- |
| `MINAGRAPH_UPLOAD_KEYSTORE_BASE64` | Base64-encoded upload keystore |
| `MINAGRAPH_KEYSTORE_PASSWORD` | Upload keystore password |
| `MINAGRAPH_KEY_PASSWORD` | Password for the `minagraph-upload` alias |

Run **Android release** from the default branch. Enter the version name and a
version code greater than the highest code already used in Play Console. The
workflow verifies the APK and AAB signatures, records SHA-256 checksums, and
creates a GitHub release draft with all three files. Upload `minagraph.aab` to
the desired track in Google Play Console.

Google Play may sign distributed APKs with a different certificate from the
upload key. If those certificates differ, the GitHub APK and Play installation
have different signing identities. The deployed
`/.well-known/assetlinks.json` must include the certificate fingerprint of
the distribution you want to open as a verified Trusted Web Activity.
