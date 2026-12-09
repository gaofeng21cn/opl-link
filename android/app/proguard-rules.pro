# JavascriptInterface bridge methods invoked from WebView JS
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# OkHttp optional TLS/platform backends
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
-dontwarn org.bouncycastle.jsse.**
-dontwarn javax.annotation.**
-dontwarn org.codehaus.mojo.animal_sniffer.**
