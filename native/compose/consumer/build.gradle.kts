plugins {
    kotlin("jvm") version "2.3.21"
    kotlin("plugin.compose") version "2.3.21"
    id("org.jetbrains.compose") version "1.12.2"
    application
}
val labIcons = rootDir.resolve("../../..").canonicalFile
val authoringSample = layout.buildDirectory.dir("generated/authoring")
val generateAuthoringSample by tasks.registering(Exec::class) {
    workingDir(labIcons)
    inputs.dir(labIcons.resolve("src"))
    inputs.file(labIcons.resolve("docs/authoring.md"))
    inputs.files("../../../pnpm-lock.yaml", "../../../scripts/lib/authoring-tutorial.js", "../../../scripts/lib/docs-markdown.js",
        "../scripts/generate-authoring-sample.mjs")
    outputs.dir(authoringSample)
    commandLine("node", "native/compose/scripts/generate-authoring-sample.mjs", authoringSample.get().asFile.absolutePath)
}
val verifiedAuthoring = providers.gradleProperty("verifiedAuthoring").map { file(it) }
kotlin {
    jvmToolchain(21)
    sourceSets.named("main") {
        kotlin.srcDir(if (verifiedAuthoring.isPresent) verifiedAuthoring else files(authoringSample).builtBy(generateAuthoringSample))
    }
}
dependencies {
    implementation("pics.lab:icons-compose:${providers.gradleProperty("iconsVersion").get()}")
    implementation(compose.desktop.currentOs)
    implementation("org.jetbrains.compose.foundation:foundation:1.12.2")
}
application { mainClass = "pics.lab.icons.consumer.MainKt" }
