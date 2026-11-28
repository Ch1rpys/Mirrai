import org.gradle.api.initialization.resolve.RepositoriesMode

// The shell is a single-module Android app: the WebView screen and the FCM
// service live in :app. There is no other module and no library of our own.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "MirraiShell"
include(":app")
