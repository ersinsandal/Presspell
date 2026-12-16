import { requireNativeModule } from 'expo-modules-core';

export type ShareResult = 'OPENED' | 'NOT_INSTALLED' | 'UNSUPPORTED' | 'PERMISSION_DENIED' | 'FAILED';
interface StoryShareModule {
  isInstagramInstalled(): Promise<boolean>;
  shareStory(fileUri: string, mime: string, appId: string, link: string): Promise<ShareResult>;
  shareMedia(fileUri: string, mime: string): Promise<ShareResult>;
  shareInstagramFeed(fileUri: string, mime: string): Promise<ShareResult>;
  sha256(fileUri: string): Promise<string>;
}
export default requireNativeModule<StoryShareModule>('StoryShare');
