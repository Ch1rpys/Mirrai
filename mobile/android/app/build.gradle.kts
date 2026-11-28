plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")

    // Firebase Messaging is the only third-party dependency in the shell: it
    // exists solely to receive push notifications, because Android does not
    // deliver them any other way. There is no analytics or crash-reporting SDK.
    //
    // The Google Services plugin requires app/google-services.json. That file
    // is downloaded from the developer's own Firebase console and belongs to
    // them; it is git-ignored and must never be committed. A build without it
    // fails on purpose — the README explains how to add it.
    id("com.google.gms.google-services")
}

android {
    namespace = "com.example.mirraishell"
    compileSdk = 35

    defaultConfig {
        // Placeholder only. Use an applicationId you own; the Firebase Android
        // app must be registered with this same id.
        applicationId = "com.example.mirraishell"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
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

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.core:core-ktx:1.13.1")

    // FCM transport only; no other Firebase product is included.
    implementation("com.google.firebase:firebase-messaging:24.1.0")
}
