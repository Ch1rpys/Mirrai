// Plugin versions are declared here and applied in :app. They are pinned so a
// later build does not silently move; the versions are what the shell was
// written against, not a set that has been verified together in this repo.
plugins {
    // compileSdk 35 needs Android Gradle Plugin 8.6 or newer.
    id("com.android.application") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    // Reads app/google-services.json, the per-developer Firebase config file.
    // That file is added locally by the user and is git-ignored; see the
    // module's build file and mobile/android/README.md.
    id("com.google.gms.google-services") version "4.4.2" apply false
}
