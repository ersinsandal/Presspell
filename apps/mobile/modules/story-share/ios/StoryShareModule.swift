import ExpoModulesCore
import UIKit
import CryptoKit

public class StoryShareModule: Module {
  private func storyURL(_ path: String) -> URL? {
    guard let url = URL(string: path), url.isFileURL else { return nil }
    let root = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("story").resolvingSymlinksInPath().path + "/"
    let candidate = url.resolvingSymlinksInPath()
    return candidate.path.hasPrefix(root) ? candidate : nil
  }
  public func definition() -> ModuleDefinition {
    Name("StoryShare")
    AsyncFunction("sha256") { (path: String) -> String in
      guard let url = self.storyURL(path) else { throw NSError(domain: "StoryShare", code: 1) }
      let data = try Data(contentsOf: url)
      return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
    AsyncFunction("isInstagramInstalled") { () -> Bool in
      guard let url = URL(string: "instagram-stories://share") else { return false }
      return UIApplication.shared.canOpenURL(url)
    }.runOnQueue(.main)
    AsyncFunction("shareInstagramFeed") { (path: String, mime: String, promise: Promise) in
      guard mime == "image/jpeg", let url = self.storyURL(path),
            let controller = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap({ $0.windows }).first(where: { $0.isKeyWindow })?.rootViewController else {
        promise.resolve("FAILED"); return
      }
      let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = controller.view
      controller.present(sheet, animated: true) { promise.resolve("OPENED") }
    }.runOnQueue(.main)
    AsyncFunction("shareStory") { (path: String, mime: String, appId: String, link: String, promise: Promise) in
      guard !appId.isEmpty, appId.allSatisfy(\.isNumber),
            let url = URL(string: "instagram-stories://share?source_application=\(appId)"),
            ["video/mp4", "image/jpeg", "image/png"].contains(mime),
            let file = self.storyURL(path) else { promise.resolve("UNSUPPORTED"); return }
      guard UIApplication.shared.canOpenURL(url) else { promise.resolve("NOT_INSTALLED"); return }
      do {
        let data = try Data(contentsOf: file)
        let key = mime == "video/mp4" ? "com.instagram.sharedSticker.backgroundVideo" : "com.instagram.sharedSticker.backgroundImage"
        UIPasteboard.general.setItems([[key: data, "public.utf8-plain-text": link]], options: [.expirationDate: Date().addingTimeInterval(300)])
        UIApplication.shared.open(url, options: [:]) { opened in promise.resolve(opened ? "OPENED" : "FAILED") }
      } catch { promise.resolve("FAILED") }
    }.runOnQueue(.main)
    AsyncFunction("shareMedia") { (path: String, mime: String, promise: Promise) in
      guard let url = self.storyURL(path),
            let controller = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap({ $0.windows }).first(where: { $0.isKeyWindow })?.rootViewController else {
        promise.resolve("FAILED"); return
      }
      let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = controller.view
      controller.present(sheet, animated: true) { promise.resolve("OPENED") }
    }.runOnQueue(.main)
  }
}
