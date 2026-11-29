plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")

    // Firebase Messaging is the only third-party dependency in the shell: it
    // exists solely to receive push notifications, because Android does not
    // deliver them any other way. There is no analytics or crash-reporting SDK.
    //
    // The Google Services plugin (which reads app/google-services.json) is
    // applied below, conditionally. See the comment there.
}

/**
 * The per-developer Firebase configuration, downloaded from the developer's own
 * Firebase console. It is git-ignored and must never be committed.
 *
 * The Google Services Gradle plugin needs it at build time, and a debug build
 * without it still has to build and launch so the shell can be reviewed on a
 * simulator: Firebase push is simply disabled in that build (BuildConfig's
 * MIRRAI_FCM_CONFIGURED is false and MainActivity does not touch
 * FirebaseMessaging). Release builds keep requiring the file, because a
 * release without a functioning push channel is not something to ship.
 */
val googleServicesConfig = file("google-services.json")

/** The placeholder application id; the Firebase Android app uses the same one. */
val mirraiApplicationId = "com.example.mirraishell"

if (googleServicesConfig.exists()) {
    apply(plugin = "com.google.gms.google-services")
} else {
    logger.lifecycle(
        "MirraiShell: app/google-services.json is missing — building with push disabled. " +
            "This is supported for debug builds only; release builds fail without it.",
    )
}

android {
    namespace = "com.example.mirraishell"
    compileSdk = 35

    defaultConfig {
        // Placeholder only. Use an applicationId you own; the Firebase Android
        // app must be registered with this same id.
        applicationId = mirraiApplicationId
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"

        // True only when the Firebase config was present at build time. The
        // activity reads this instead of calling FirebaseMessaging blindly:
        // without FirebaseOptions, FirebaseMessaging.getInstance() throws.
        buildConfigField("boolean", "MIRRAI_FCM_CONFIGURED", googleServicesConfig.exists().toString())
    }

    buildTypes {
        release {
            // Nothing to shrink; the shell's own code is two screens and one
            // service. Keeping it off also keeps the first release build easy
            // to compare against the debug build.
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    buildFeatures {
        // Needed for the MIRRAI_FCM_CONFIGURED field above.
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

/**
 * A release build without app/google-services.json is refused with a readable
 * message instead of producing an APK that silently cannot receive push.
 */
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    doFirst {
        if (!googleServicesConfig.exists()) {
            throw GradleException(
                "Release builds need app/google-services.json. Create a Firebase Android app " +
                    "for applicationId $mirraiApplicationId and download the config file; see " +
                    "mobile/android/README.md. (Debug builds are allowed without it, with push disabled.)",
            )
        }
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.core:core-ktx:1.13.1")

    // FCM transport only; no other Firebase product is included.
    implementation("com.google.firebase:firebase-messaging:24.1.0")
}
