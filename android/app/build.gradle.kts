plugins {
    id("com.android.application")
}

android {
    namespace = "com.voiceserver"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.voiceserver.voiceapp"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "2.0.0"
        ndk {
            abiFilters += "arm64-v8a"
        }
    }

    signingConfigs {
        getByName("debug") {
            isV1SigningEnabled = true
            isV2SigningEnabled = true
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }
}

dependencies {
    implementation(files("libs/sherpa-onnx.aar"))
    // sherpa-onnx AAR 由 Kotlin 编译，运行时依赖 kotlin-stdlib（Intrinsics 等），纯 Java 项目必须显式引入
    implementation("org.jetbrains.kotlin:kotlin-stdlib:1.9.22")
    implementation("org.nanohttpd:nanohttpd:2.3.1")
}
