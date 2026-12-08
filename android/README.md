# MinaGraph for Android

The Android app is a Trusted Web Activity for `https://webapp.minagraph.com`.
It uses the existing package ID `com.minagraph.app`, requires Android 7.0
(API 24) for Google Play automatic protection, and targets Android API 36.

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

Run **Android release** from the default branch. Enter the version name.
By default, the workflow calculates the version code from UTC build time
using the same epoch as Mina Rust Node. Enter a manual code if needed to
stay above the highest code already used in Play Console.

The workflow verifies that the APK and AAB have the same signing certificate.
Download `minagraph.aab` from the **minagraph-android-play-bundle** artifact,
which also contains its SHA-256 checksum and build information. Upload the
bundle to the desired track in Google Play Console. Select **Also create a
GitHub release draft** to prepare a draft in the same run.

Google Play may sign distributed APKs with a different certificate from the
upload key. If those certificates differ, the GitHub APK and Play installation
have different signing identities. The deployed
`/.well-known/assetlinks.json` must include the certificate fingerprint of
the distribution you want to open as a verified Trusted Web Activity.
