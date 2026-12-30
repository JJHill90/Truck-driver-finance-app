import java.io.File
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val keystorePropertiesFile = listOf(
    rootProject.file("keystore.properties"),
    file("keystore.properties")
).firstOrNull { it.exists() }

val keystoreProperties = Properties()
if (keystorePropertiesFile != null) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}

val versionPropertiesFile = rootProject.file("version.properties")
fun loadAppVersion(): Pair<Int, String> {
    require(versionPropertiesFile.exists()) {
        "Missing ${versionPropertiesFile.absolutePath}"
    }
    val props = Properties()
    versionPropertiesFile.inputStream().use { props.load(it) }
    val code = props.getProperty("VERSION_CODE")?.toIntOrNull()
        ?: error("VERSION_CODE missing or not an integer in version.properties")
    val name = props.getProperty("VERSION_NAME")?.trim().orEmpty()
    require(name.isNotEmpty()) { "VERSION_NAME missing in version.properties" }
    return code to name
}

fun taskRequestIncludes(name: String): Boolean {
    val names = gradle.startParameter.taskNames.map { it.trim() }
    // `gradlew help --task bumpVersion` must not bump; only an explicit bumpVersion task.
    if (names.any { it.substringAfterLast(':') == "help" || it.substringAfterLast(':') == "tasks" }) {
        return false
    }
    return names.any { requested ->
        requested.trim().substringAfterLast(':') == name
    }
}

fun bumpVersionProperties() {
    val (oldCode, oldName) = loadAppVersion()
    val parts = oldName.split('.').toMutableList()
    val patch = parts.lastOrNull()?.toIntOrNull()
        ?: error("VERSION_NAME '$oldName' must end with a numeric patch (e.g. 2.2.5 or 1.18)")
    parts[parts.lastIndex] = (patch + 1).toString()
    val newCode = oldCode + 1
    val newName = parts.joinToString(".")
    val header = listOf(
        "# Last Play-uploaded version. For the next release, from the project root run:",
        "#   gradlew bumpVersion clean bundleRelease",
        "# That increments VERSION_CODE by 1 and the last number of VERSION_NAME, then builds.",
        "# Do not run bumpVersion for debug builds or Android Studio sync."
    )
    versionPropertiesFile.writeText(
        (header + "VERSION_CODE=$newCode" + "VERSION_NAME=$newName" + "").joinToString("\n")
    )
    println("Bumped version $oldCode/$oldName -> $newCode/$newName")
}

// Bump during configuration when bumpVersion is an explicit task, so the same
// invocation of `gradlew bumpVersion clean bundleRelease` builds the new version.
// Does not run on IDE sync, help, printVersion, or a plain bundleRelease.
if (taskRequestIncludes("bumpVersion")) {
    bumpVersionProperties()
}

val (appVersionCode, appVersionName) = loadAppVersion()

android {
    namespace = "com.gotaxation.godriverhub"
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = "com.gotaxation.godriverhub"
        minSdk = 24
        targetSdk = 37
        versionCode = appVersionCode
        versionName = appVersionName

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    if (keystorePropertiesFile != null) {
        signingConfigs {
            create("release") {
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
                val storePath = keystoreProperties.getProperty("storeFile")
                val store = File(storePath)
                storeFile = if (store.isAbsolute) store else rootProject.file(storePath)
                storePassword = keystoreProperties.getProperty("storePassword")
            }
        }
    }

    buildTypes {
        release {
            optimization {
                enable = true
                packageScope = setOf("androidx.**", "kotlin.**", "kotlinx.**")
            }
            if (keystorePropertiesFile != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    buildFeatures {
        compose = true
    }
}

dependencies {
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.webkit)
    implementation("com.android.billingclient:billing-ktx:9.2.1")
    testImplementation(libs.junit)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
    debugImplementation(libs.androidx.compose.ui.tooling)
}

tasks.register("printVersion") {
    group = "versioning"
    description = "Prints VERSION_CODE and VERSION_NAME from version.properties"
    val versionFile = versionPropertiesFile
    doLast {
        val props = Properties()
        versionFile.inputStream().use { props.load(it) }
        println("versionCode=${props.getProperty("VERSION_CODE")} versionName=${props.getProperty("VERSION_NAME")}")
    }
}

tasks.register("bumpVersion") {
    group = "versioning"
    description = "Increments VERSION_CODE by 1 and the last number of VERSION_NAME in version.properties"
    notCompatibleWithConfigurationCache("Writes version.properties before the Android plugin reads it")
    val versionFile = versionPropertiesFile
    doLast {
        val props = Properties()
        versionFile.inputStream().use { props.load(it) }
        println("version.properties is now versionCode=${props.getProperty("VERSION_CODE")} versionName=${props.getProperty("VERSION_NAME")}")
    }
}