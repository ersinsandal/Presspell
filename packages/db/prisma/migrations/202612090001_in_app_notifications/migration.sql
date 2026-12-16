CREATE FUNCTION presspell_notify_members(
  workspace_id UUID, job_id UUID, kind TEXT, event_key TEXT,
  notification_title TEXT, notification_body TEXT, administrators_only BOOLEAN
) RETURNS VOID LANGUAGE SQL AS $$
  INSERT INTO "Notification" (id, "workspaceId", "userId", "jobId", type, "dedupeKey", title, "safeBody")
  SELECT gen_random_uuid(), workspace_id, member."userId", job_id, kind,
         workspace_id::TEXT || ':' || event_key, notification_title, notification_body
  FROM "Membership" AS member
  JOIN "User" AS recipient ON recipient.id = member."userId" AND recipient.active
  WHERE member."workspaceId" = workspace_id
    AND (member.role IN ('OWNER', 'ADMIN') OR (member.role = 'EDITOR' AND NOT administrators_only))
  ON CONFLICT ("userId", "dedupeKey") DO NOTHING;
$$;

CREATE FUNCTION presspell_notify_job_transition() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  kind TEXT;
  notification_title TEXT;
  notification_body TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = NEW.state THEN
    RETURN NEW;
  END IF;

  IF NEW.state = 'READY' AND NEW.channel = 'X' THEN
    kind := 'X_READY'; notification_title := 'X paylaşımı hazır';
    notification_body := 'Başlık ve bağlantıyı kontrol edip paylaşımı açabilirsiniz.';
  ELSIF NEW.state = 'READY' AND NEW.channel = 'INSTAGRAM_STORY' THEN
    kind := 'STORY_READY'; notification_title := 'Instagram Hikâyesi hazır';
    notification_body := 'Hikâyeyi açabilir ve bağlantıyı kopyalayabilirsiniz.';
  ELSIF NEW.state = 'APPROVAL' OR (NEW.state = 'REVIEW' AND NEW."assetId" IS NOT NULL AND NEW.channel IN ('INSTAGRAM_FEED', 'FACEBOOK')) THEN
    kind := 'APPROVAL_REQUIRED'; notification_title := 'İş editör incelemesi bekliyor';
    notification_body := 'İşi açarak içeriği ve geçerli yayın koşullarını kontrol edin.';
  ELSIF NEW.state = 'REVIEW' THEN
    kind := 'REVIEW_REQUIRED'; notification_title := 'İçerik incelemesi gerekli';
    notification_body := 'Kaynak, görsel veya politika nedeniyle işin gözden geçirilmesi gerekiyor.';
  ELSIF NEW.state = 'FAILED' THEN
    kind := 'FAILED'; notification_title := 'İş tamamlanamadı';
    notification_body := 'Hatayı ve uygulanabilecek işlemleri iş ayrıntısında inceleyin.';
  ELSIF NEW.state = 'UNKNOWN' THEN
    kind := 'UNKNOWN'; notification_title := 'Yayın sonucu doğrulanamadı';
    notification_body := 'Yeniden göndermeden önce platform hesabını kontrol edin.';
  END IF;

  IF kind IS NOT NULL THEN
    PERFORM presspell_notify_members(NEW."workspaceId", NEW.id, kind,
      NEW.id::TEXT || ':' || NEW.revision::TEXT || ':' || kind, notification_title, notification_body, FALSE);
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION presspell_notify_source_failures() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active AND OLD.failures < 3 AND NEW.failures >= 3 AND NEW."lastPollAt" IS NOT NULL THEN
    PERFORM presspell_notify_members(NEW."workspaceId", NULL, 'SOURCE_STALE',
      NEW.id::TEXT || ':SOURCE_STALE:' || EXTRACT(EPOCH FROM NEW."lastPollAt")::TEXT,
      'RSS kaynağına ulaşılamıyor', 'Art arda üç RSS taraması başarısız oldu. Kaynaklar ekranında durumu kontrol edin.', TRUE);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Presspell_job_notification"
AFTER INSERT OR UPDATE OF state ON "PublishJob"
FOR EACH ROW EXECUTE FUNCTION presspell_notify_job_transition();

CREATE TRIGGER "Presspell_feed_notification"
AFTER UPDATE OF failures ON "Feed"
FOR EACH ROW EXECUTE FUNCTION presspell_notify_source_failures();
