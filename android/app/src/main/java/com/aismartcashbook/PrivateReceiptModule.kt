package com.aismartcashbook

import android.util.Base64
import com.facebook.react.bridge.*
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread

/** No redirects, shared HTTP cache, or on-disk download manager. */
class PrivateReceiptModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "PrivateReceipt"

  @ReactMethod
  fun read(origin: String, name: String, token: String, business: String, promise: Promise) {
    thread {
      try {
        require(origin.matches(Regex("https://[A-Za-z0-9.-]+(:[0-9]+)?")))
        require(name.matches(Regex("[a-f0-9]{32}[.](jpg|jpeg|png|webp|pdf|heic)")))
        val connection = URL("$origin/uploads/$name").openConnection() as HttpsURLConnection
        try {
          connection.instanceFollowRedirects = false
          connection.useCaches = false
          connection.connectTimeout = 15000
          connection.readTimeout = 30000
          connection.setRequestProperty("Authorization", "Bearer $token")
          connection.setRequestProperty("X-Business-Id", business)
          val status = connection.responseCode
          val result = Arguments.createMap()
          result.putInt("status", status)
          result.putBoolean("revoked", connection.getHeaderField("X-Bolcash-Access") == "revoked")
          if (status == 200) {
            require(connection.contentLength in 1..10485760)
            val bytes = ByteArray(connection.contentLength)
            connection.inputStream.use { java.io.DataInputStream(it).readFully(bytes) }
            result.putString("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
          }
          promise.resolve(result)
        } finally {
          connection.disconnect()
        }
      } catch (_: Exception) {
        promise.reject("receipt", "Attachment unavailable")
      }
    }
  }
}
