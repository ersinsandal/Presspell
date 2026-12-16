import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const android = readFileSync('apps/mobile/modules/story-share/android/src/main/java/expo/modules/storyshare/StoryShareModule.kt', 'utf8');
const manifest = readFileSync('apps/mobile/modules/story-share/android/src/main/AndroidManifest.xml', 'utf8');
const paths = readFileSync('apps/mobile/modules/story-share/android/src/main/res/xml/presspell_share_paths.xml', 'utf8');
const ios = readFileSync('apps/mobile/modules/story-share/ios/StoryShareModule.swift', 'utf8');

describe('Instagram native handoff safety contract', () => {
  it('uses a PNG-capable Stories intent with the real source app ID and scoped read grant', () => {
    expect(android).toContain('com.instagram.share.ADD_TO_STORY');
    expect(android).toContain('setPackage("com.instagram.android")');
    expect(android).toContain('putExtra("source_application", appId)');
    expect(android).toContain('setDataAndType(content, mime)');
    expect(android).toContain('FileProvider.getUriForFile');
    expect(android).toContain('file.path.startsWith(root.path + File.separator)');
    expect(android).toContain('"image/png"');
    expect(android).toContain('FLAG_GRANT_READ_URI_PERMISSION');
    expect(android).toContain('ClipData.newUri');
    expect(android).not.toContain('context.grantUriPermission(');
    expect(manifest).toContain('android:exported="false"');
    expect(paths).toContain('path="story/"');
  });
  it('uses Meta’s background image pasteboard key with an expiring iOS handoff', () => {
    expect(ios).toContain('instagram-stories://share?source_application=');
    expect(ios).toContain('com.instagram.sharedSticker.backgroundImage');
    expect(ios).toContain('.expirationDate');
  });
});
