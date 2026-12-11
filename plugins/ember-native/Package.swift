// swift-tools-version: 5.9
import PackageDescription

// FFmpeg 8.1.3 for iOS (LGPL "min" build: every built-in FFmpeg codec and filter, plus Apple's
// hardware video encoder). Prebuilt by github.com/sk3llo/ffmpeg_kit_flutter; checksums pinned.
let ff = "https://github.com/sk3llo/ffmpeg_kit_flutter/releases/download/8.1.3-min"

let package = Package(
    name: "EmberNative",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "EmberNative", targets: ["EmberNativePlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")
    ],
    targets: [
        .binaryTarget(name: "ffmpegkit", url: "\(ff)/ffmpegkit.xcframework.zip", checksum: "c87ffc5e2faeaeab5dd857ddb1590e103eda1f7267edfd6b03b2dce534e80ae6"),
        .binaryTarget(name: "libavcodec", url: "\(ff)/libavcodec.xcframework.zip", checksum: "d8a402ab885f738aa323a1dbe204b650baaba6be2e88fdf9ee847b922a090293"),
        .binaryTarget(name: "libavdevice", url: "\(ff)/libavdevice.xcframework.zip", checksum: "a14de6e1100ca96e85b334213b787dec983ad56bf25e01a1f3c478e5478dad34"),
        .binaryTarget(name: "libavfilter", url: "\(ff)/libavfilter.xcframework.zip", checksum: "3d3f170a0b9b65e512525357181074019c192e7142622837e638660b5ea3804e"),
        .binaryTarget(name: "libavformat", url: "\(ff)/libavformat.xcframework.zip", checksum: "1c610459e867177d212610eebc4ec6bc0101158cfb4c82bc8050c172b21cea15"),
        .binaryTarget(name: "libavutil", url: "\(ff)/libavutil.xcframework.zip", checksum: "46762445c1f5ee88494567a9569e9b56fb28e702d17250afc80a5db3da7de560"),
        .binaryTarget(name: "libswresample", url: "\(ff)/libswresample.xcframework.zip", checksum: "29f2ca9a5bd8adb3d8d893071fd444b80eac11bd89a26f84ab77b37d3444a9f2"),
        .binaryTarget(name: "libswscale", url: "\(ff)/libswscale.xcframework.zip", checksum: "d92404393df92fd480aa8ef1a35bee3e697ce03c9f8de6c408aa193e6d74552a"),
        .target(
            name: "EmberNativePlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                "ffmpegkit", "libavcodec", "libavdevice", "libavfilter", "libavformat", "libavutil", "libswresample", "libswscale"
            ],
            path: "ios/Sources/EmberNativePlugin",
            resources: [.copy("PrivacyInfo.xcprivacy")])
    ]
)
