// Top-level build file where you can add configuration options common to all sub-projects/modules.
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.compose) apply false
}

tasks.register("bumpVersion") {
    group = "versioning"
    description = "Increments VERSION_CODE by 1 and the last number of VERSION_NAME in version.properties"
    dependsOn(":app:bumpVersion")
}

tasks.register("printVersion") {
    group = "versioning"
    description = "Prints VERSION_CODE and VERSION_NAME from version.properties"
    dependsOn(":app:printVersion")
}