# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# TikTok SDK
-dontwarn com.android.installreferrer.api.InstallReferrerClient$Builder
-dontwarn com.android.installreferrer.api.InstallReferrerClient
-dontwarn com.android.installreferrer.api.InstallReferrerStateListener

# ---- R8 (minify + obfuscation) rules, added 2026-12 ----
# Keep line numbers so Play can deobfuscate stack traces with mapping.txt.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
-keepattributes Signature,InnerClasses,EnclosingMethod,*Annotation*

# Gson models: Gson reads and writes field names by reflection, and many
# fields here have no @SerializedName. Keep every Retrofit request/response
# model (data.models and the phone DTOs) with their fields and constructors.
-keep class com.kreativekoala.scribeai.data.models.** { *; }
-keep class com.kreativekoala.scribeai.phone.PhoneCallStatusDto { *; }
-keep class com.kreativekoala.scribeai.phone.*Dto { *; }
-keep class com.kreativekoala.scribeai.phone.*Request { *; }
-keep class com.kreativekoala.scribeai.phone.*Response { *; }

# Twilio Voice SDK: JNI calls back into these classes by name.
-keep class com.twilio.** { *; }
-keep class tvo.webrtc.** { *; }
-dontwarn tvo.webrtc.**

# TikTok Business SDK reflects on its own classes and on Play Billing.
-keep class com.tiktok.** { *; }
-dontwarn com.tiktok.**

# WorkManager < 2.10 under R8 full mode: its consumer rule keeps InputMerger subclasses
# but not their constructors, and WorkManager creates OverwritingInputMerger by
# reflection. Without this every job fails with "Could not create Input Merger".
# (Worker constructors are already kept by work-runtime's own public <init>(...) rule.)
-keep class * extends androidx.work.InputMerger { <init>(); }
