import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val signingStore = providers.environmentVariable("OPL_ANDROID_RELEASE_KEYSTORE").orNull?.let(::file)
val signingPassword = providers.environmentVariable("OPL_ANDROID_RELEASE_STORE_PASSWORD").orNull
val signingAlias = providers.environmentVariable("OPL_ANDROID_RELEASE_KEY_ALIAS").orNull
val signingKeyPassword = providers.environmentVariable("OPL_ANDROID_RELEASE_KEY_PASSWORD").orNull
val releaseSigningReady = signingStore?.isFile == true && !signingPassword.isNullOrEmpty() &&
    !signingAlias.isNullOrEmpty() && !signingKeyPassword.isNullOrEmpty()

android {
    namespace = "cn.onepersonlab.opl.link"
    compileSdk = 35

    defaultConfig {
        applicationId = "cn.onepersonlab.opl.link"
        minSdk = 29
        targetSdk = 35
        versionCode = 14
        versionName = "0.5.0-beta.1"
        ndk.abiFilters += "arm64-v8a"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (releaseSigningReady) {
            create("release") {
                storeFile = signingStore
                storePassword = signingPassword
                keyAlias = signingAlias
                keyPassword = signingKeyPassword
            }
        }
    }

    flavorDimensions += "distribution"
    productFlavors {
        create("base") {
            dimension = "distribution"
            buildConfigField("String", "DISTRIBUTION_FLAVOR", "\"base\"")
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (releaseSigningReady) signingConfig = signingConfigs.getByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

androidComponents.onVariants { variant ->
    variant.packaging.jniLibs.useLegacyPackaging.set(false)
}

kotlin {
    compilerOptions.jvmTarget.set(JvmTarget.JVM_11)
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
