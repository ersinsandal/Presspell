package expo.modules.storyshare

import android.content.Intent
import android.content.ClipData
import android.net.Uri
import androidx.core.content.FileProvider
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Queues
import java.io.File
import java.security.MessageDigest

class StoryShareModule : Module() {
  private fun uri(path: String): Uri {
    val context = requireNotNull(appContext.reactContext)
    val parsed = Uri.parse(path)
    require(parsed.scheme == "file" && parsed.authority.isNullOrEmpty())
    val file = File(requireNotNull(parsed.path)).canonicalFile
    val root = File(context.cacheDir, "story").canonicalFile
    require(file.isFile && file.path.startsWith(root.path + File.separator))
    return FileProvider.getUriForFile(context, "${context.packageName}.presspell.share", file)
  }

  override fun definition() = ModuleDefinition {
    Name("StoryShare")
    AsyncFunction("sha256") { path: String ->
      val parsed = Uri.parse(path)
      require(parsed.scheme == "file" && parsed.authority.isNullOrEmpty())
      val file = File(requireNotNull(parsed.path)).canonicalFile
      val root = File(requireNotNull(appContext.reactContext).cacheDir, "story").canonicalFile
      require(file.isFile && file.path.startsWith(root.path + File.separator))
      val digest = MessageDigest.getInstance("SHA-256")
      file.inputStream().use { input ->
        val buffer = ByteArray(8192)
        while (true) { val count = input.read(buffer); if (count < 0) break; digest.update(buffer, 0, count) }
      }
      digest.digest().joinToString("") { "%02x".format(it) }
    }
    AsyncFunction("isInstagramInstalled") {
      val context = requireNotNull(appContext.reactContext)
      try { context.packageManager.getPackageInfo("com.instagram.android", 0); true }
      catch (_: android.content.pm.PackageManager.NameNotFoundException) { false }
    }
    AsyncFunction("shareStory") { path: String, mime: String, appId: String, link: String ->
      val context = requireNotNull(appContext.reactContext)
      val activity = appContext.currentActivity ?: return@AsyncFunction "FAILED"
      if (!appId.matches(Regex("[0-9]+"))) return@AsyncFunction "UNSUPPORTED"
      if (mime !in listOf("video/mp4", "image/jpeg", "image/png")) return@AsyncFunction "UNSUPPORTED"
      try {
        val content = uri(path)
        val intent = Intent("com.instagram.share.ADD_TO_STORY").apply {
          setPackage("com.instagram.android")
          putExtra("source_application", appId)
          setDataAndType(content, mime)
          clipData = ClipData.newUri(context.contentResolver, "Story", content)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        if (intent.resolveActivity(context.packageManager) == null) return@AsyncFunction "NOT_INSTALLED"
        activity.startActivity(intent)
        "OPENED"
      } catch (_: SecurityException) { "PERMISSION_DENIED" }
        catch (_: Exception) { "FAILED" }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("shareInstagramFeed") { path: String, mime: String ->
      val activity = appContext.currentActivity ?: return@AsyncFunction "FAILED"
      if (mime != "image/jpeg") return@AsyncFunction "UNSUPPORTED"
      try {
        val content = uri(path)
        val intent = Intent(Intent.ACTION_SEND).apply {
          setPackage("com.instagram.android")
          type = mime
          putExtra(Intent.EXTRA_STREAM, content)
          clipData = ClipData.newUri(activity.contentResolver, "Gönderi", content)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        if (intent.resolveActivity(activity.packageManager) == null) return@AsyncFunction "NOT_INSTALLED"
        activity.startActivity(intent)
        "OPENED"
      } catch (_: SecurityException) { "PERMISSION_DENIED" }
        catch (_: Exception) { "FAILED" }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("shareMedia") { path: String, mime: String ->
      val activity = appContext.currentActivity ?: return@AsyncFunction "FAILED"
      if (mime !in listOf("video/mp4", "image/jpeg", "image/png")) return@AsyncFunction "UNSUPPORTED"
      try {
        val content = uri(path)
        val intent = Intent(Intent.ACTION_SEND).apply {
          type = mime
          putExtra(Intent.EXTRA_STREAM, content)
          clipData = ClipData.newUri(activity.contentResolver, "Hikâye", content)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(intent, "Medyayı paylaş")); "OPENED"
      } catch (_: SecurityException) { "PERMISSION_DENIED" }
        catch (_: Exception) { "FAILED" }
    }.runOnQueue(Queues.MAIN)
  }
}
