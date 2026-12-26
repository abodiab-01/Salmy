# دليل إعداد `STORAGE_CONFIG` والانتقال إلى التوزيع الأفقي الكامل

أصبح المتغير المركزي **`STORAGE_CONFIG`** هو المصدر **الوحيد والحصري** لإدارة قواعد البيانات ومستودعات الملفات في تطبيق Salmy. لا يعتمد التطبيق على `DATABASE_URL` أو على المتغيرات القديمة (`DATA_URL*`, `DATA_IMG*`, `DATA_PANEL*`, `IMG_PANEL*`) ولا يستخدمها كخيار احتياطي عند فقدان `STORAGE_CONFIG` أو تلفه.

> **تنبيه أمني:** جميع الروابط والمفاتيح وكلمات المرور في هذا الدليل هي **أمثلة وهمية (placeholders)** للشرح فقط. لا تضع أي بيانات سرية حقيقية داخل Git أو ملفات التوثيق أو الواجهة الأمامية.

---

## 1. كيفية إنشاء متغير `STORAGE_CONFIG`

`STORAGE_CONFIG` هو متغير بيئة واحد يحتوي على كائن JSON صالح يضم أربع مجموعات مستقلة ومعزولة:

| المجموعة | الاستخدام | النوع المسموح فقط |
| --- | --- | --- |
| `database` | جميع بيانات الموقع (مستخدمون، جلسات، محادثات، رسائل، مجموعات، مكالمات، حظر، إعدادات، بيانات وصفية للمرفقات) | PostgreSQL / Neon (`postgres://` أو `postgresql://`) |
| `images` | ملفات الوسائط والمرفقات وصور الموقع الفعلية (مع إزالة التكرار ببصمة SHA-256) | Object Storage (`https://`, `http://`, `s3://`, `r2://`) |
| `panel` | بيانات لوحة التحكم المستقلة (بيانات دخول الإدارة، سجل التدقيق `admin_audit_logs`، سلة المحذوفات `admin_trash_items`) | PostgreSQL / Neon (`postgres://` أو `postgresql://`) |
| `panel_images` | صور ومرفقات لوحة التحكم المستقلة | Object Storage (`https://`, `http://`, `s3://`, `r2://`) |

يُمنع منعاً باتاً خلط روابط PostgreSQL داخل `images` أو `panel_images`، أو وضع روابط Object Storage داخل `database` أو `panel`. في حال وجود أي رابط غير صالح أو نوع مخالف داخل أي مجموعة، يُرفض التحقق من تلك المجموعة بالكامل ولا يتم تجاوز الخطأ بصمت.

---

## 2. مثال إعداد 3 قواعد بيانات PostgreSQL في `database`

يمكن إضافة عدد غير محدود عملياً من الروابط في مصفوفة `database`:

```json
{
  "database": [
    {
      "id": "site-eu-1",
      "url": "postgresql://salmy_user:REPLACE_PASSWORD_1@db-eu-1.example.invalid:5432/salmy_site?sslmode=require",
      "weight": 1,
      "enabled": true,
      "region": "eu-central-1"
    },
    {
      "id": "site-eu-2",
      "url": "postgresql://salmy_user:REPLACE_PASSWORD_2@db-eu-2.example.invalid:5432/salmy_site?sslmode=require",
      "weight": 2,
      "enabled": true,
      "region": "eu-west-1"
    },
    {
      "id": "site-us-1",
      "url": "postgresql://salmy_user:REPLACE_PASSWORD_3@db-us-1.example.invalid:5432/salmy_site?sslmode=require",
      "weight": 1,
      "enabled": true,
      "region": "us-east-1"
    }
  ],
  "images": [],
  "panel": [],
  "panel_images": []
}
```

تشارك جميع القواعد الثلاث في حفظ بيانات الموقع عبر **Consistent Hashing** و **Virtual Shards** دون تخصيص قاعدة لنوع معين من البيانات ودون نسخ السجلات بينها.

---

## 3. مثال إعداد مستودعات `images` للصور والوسائط

يقبل التطبيق التخزين عبر Object Storage بمصادقة `s3_sigv4` (لـ AWS S3 / Cloudflare R2 / MinIO / Backblaze B2 المتوافق مع S3) أو `bearer` (لواجهات HTTP خاصة تقبل `PUT`/`GET`/`HEAD`/`DELETE`):

```json
{
  "images": [
    {
      "id": "media-r2-eu",
      "url": "https://REPLACE_ACCOUNT_ID.r2.cloudflarestorage.com/salmy-site-media",
      "weight": 2,
      "enabled": true,
      "region": "auto",
      "auth": {
        "type": "s3_sigv4",
        "accessKeyId": "REPLACE_R2_ACCESS_KEY_ID",
        "secretAccessKey": "REPLACE_R2_SECRET_ACCESS_KEY",
        "region": "auto",
        "service": "s3"
      }
    },
    {
      "id": "media-s3-us",
      "url": "https://salmy-site-media-us.s3.us-east-1.amazonaws.com",
      "weight": 1,
      "enabled": true,
      "region": "us-east-1",
      "auth": {
        "type": "s3_sigv4",
        "accessKeyId": "REPLACE_AWS_ACCESS_KEY_ID",
        "secretAccessKey": "REPLACE_AWS_SECRET_ACCESS_KEY",
        "region": "us-east-1",
        "service": "s3"
      }
    },
    {
      "id": "media-gateway-1",
      "url": "https://media-gw.example.invalid/salmy-media",
      "weight": 1,
      "enabled": true,
      "region": "eu-central-1",
      "auth": {
        "type": "bearer",
        "token": "REPLACE_MEDIA_BEARER_TOKEN"
      }
    }
  ]
}
```

> **ملاحظة:** رفع المرفقات عبر `/api/threads/:threadId/attachments` يتطلب إعداد مستودع واحد على الأقل داخل `images`. إذا كانت `images` فارغة أو غير متاحة، يُعيد الخادم الخطأ `503` ولا يخزّن الملفات بصمت داخل PostgreSQL كـ base64.

---

## 4. مثال إعداد `panel` و`panel_images` (لوحة التحكم المستقلة)

تبقى بيانات لوحة التحكم معزولة كلياً عن `database` و`images`:

```json
{
  "panel": [
    {
      "id": "panel-db-1",
      "url": "postgresql://panel_user:REPLACE_PANEL_PASS_1@panel-1.example.invalid:5432/salmy_panel?sslmode=require",
      "weight": 1,
      "enabled": true,
      "region": "eu-central-1"
    },
    {
      "id": "panel-db-2",
      "url": "postgresql://panel_user:REPLACE_PANEL_PASS_2@panel-2.example.invalid:5432/salmy_panel?sslmode=require",
      "weight": 1,
      "enabled": true,
      "region": "eu-west-1"
    }
  ],
  "panel_images": [
    {
      "id": "panel-media-1",
      "url": "https://REPLACE_ACCOUNT_ID.r2.cloudflarestorage.com/salmy-panel-media",
      "weight": 1,
      "enabled": true,
      "region": "auto",
      "auth": {
        "type": "s3_sigv4",
        "accessKeyId": "REPLACE_PANEL_R2_KEY_ID",
        "secretAccessKey": "REPLACE_PANEL_R2_SECRET_KEY",
        "region": "auto",
        "service": "s3"
      }
    }
  ]
}
```

---

## 5. إعداد المصادقة والأسرار بأمان

1. خزّن `STORAGE_CONFIG` في مدير الأسرار لدى مزوّد الاستضافة (Secrets / Environment Variables) كسطر JSON واحد مضغوط (minified).
2. أنشئ مستخدمي قواعد بيانات بأقل صلاحيات لازمة (Least Privilege) ومفاتيح S3/R2 مقيدة بـ Bucket واحد لكل مجموعة (`images` منفصل عن `panel_images`).
3. فعّل `sslmode=require` لجميع روابط PostgreSQL الإنتاجية، و`HTTPS` لجميع مستودعات Object Storage.
4. لا تعرض كلمات المرور أو مفاتيح S3 أو رموز Bearer في أي سجل أو استجابة API أو لوحة تحكم؛ يقوم `StorageManager` بإخفائها تلقائياً عند المراقبة.

---

## 6. شرح الحقول: `id` و`weight` و`enabled` و`region`

- **`id`** *(اختياري ومُوصى به بشدة)*: معرّف ثابت وفريد للعقدة داخل المجموعة (مثل `site-eu-1`). تثبيته يمنع تغيّر مواقع السجلات عند تعديل ترتيب المصفوفة أو تدوير كلمة المرور.
- **`weight`** *(افتراضي: `1`)*: وزن نسبي للتحكم بعدد Virtual Shards على العقدة. يجب أن يكون رقماً موجباً (`> 0`). عقدة بوزن `2` تستقبل تقريباً ضعف عدد السجلات مقارنة بعقدة بوزن `1`.
- **`enabled`** *(افتراضي: `true`)*: عند تعيينه إلى `false` تدخل العقدة وضع **التفريغ (`draining`)**؛ تبقى متاحة لقراءة السجلات القديمة الموجودة عليها ولا تستقبل أي كتابات جديدة.
- **`region`** *(اختياري)*: وصف جغرافي للعقدة يظهر في لوحة المراقبة (مثل `eu-central-1` أو `auto`) لتسهيل التشخيص وتوزيع الأقاليم.
- **`auth`** *(لـ Object Storage فقط)*: كائن مصادقة (`none` | `bearer` | `s3_sigv4`). يُرفض وضع `auth` على روابط PostgreSQL.

---

## 7. كيفية إضافة قاعدة بيانات جديدة (Scale-Out)

1. أنشئ قاعدة PostgreSQL جديدة فارغة وتأكد من قبولها الاتصال عبر TLS.
2. أضف عنصراً جديداً بمصفوفة `database` (أو `panel`) مع `id` فريد و`weight: 1` و`enabled: true`.
3. أعد تشغيل الخدمة أو حدّث البيئة ليقوم `StorageManager` بإعادة قراءة `STORAGE_CONFIG`.
4. افتح **لوحة الإدارة ← التوزيع الأفقي والتخزين**:
   - اضغط **فحص الاتصال** للتأكد من سلامة العقدة الجديدة.
   - اضغط **إنشاء العناصر المفقودة فقط** لتطبيق الجداول والفهارس بشكل إضافي وآمن دون مساس بالبيانات القديمة.
   - اضغط **خطة توزيع تجريبية (Dry-Run)** لمعاينة السجلات المقترح نقلها عبر Consistent Hashing (نقل جزئي فقط وليس إعادة خلط كاملة).
5. عند الحاجة، يمكن تنفيذ إعادة التوازن تدريجياً مع التحقق والتراجع الفعلي (`rollbackRebalanceJob`) إذا لزم الأمر.

---

## 8. كيفية تعطيل أو استبدال رابط

- **تعطيل مؤقت آمن (بدون فقدان بيانات):** اضبط `"enabled": false` للعقدة، ثم حدّث `STORAGE_CONFIG`. ستتوقف الكتابات الجديدة فوراً بينما تظل القراءات متاحة.
- **استبدال بيانات الدخول (تدوير كلمة المرور):** حافظ على نفس الـ `id` وغيّر فقط كلمة المرور أو الـ host في `url` حتى لا تتغير خريطة المواقع في `shard_registry`.
- **إزالة عقدة نهائياً:** لا تحذف عقدة تحتوي على سجلات نشطة قبل نقل جميع سجلاتها والتحقق منها.

---

## 9. التحقق من الاتصالات ومراقبة التوزيع

1. **فحص الصحة العام:** `GET /api/health` يعرض `databaseConfigured` و`storageConfigured` و`panelConfigured` و`configSource` و`architectureMode` (بدون كشف أي أسرار).
2. **لوحة الإدارة (`AdminShardingSection`):** تعرض حالة المجموعات الأربع، أسماء/معرفات العقد، الإقليم `region`، نوع المصادقة، حالة القاطع الكهربائي (`closed`/`open`/`half_open`)، الأوزان، وضع التفريغ، عدد السجلات، الأحجام، نسب التوزيع، أخطاء الاتصال، حالة `shard_registry`، ومهام إعادة التوازن.
3. **الفحوص الموصى بها بعد كل تعديل:**
   - فحص الاتصال (`probe`).
   - فحص البنية تجريبياً (`dry_run`).
   - فحص اتساق `shard_registry`.

---

## 10. النسخ الاحتياطي والاستعادة (Backup & Restore)

- خذ نسخاً احتياطية مستقلة ومنسقة زمنياً لكل قاعدة في `database` ولكل قاعدة في `panel` (عبر `pg_dump` أو Snapshots مزوّد السحابة).
- فعّل Versioning ونسخ احتياطية لمستودعات Object Storage (`images` و`panel_images`).
- احفظ نسخة من بنية `STORAGE_CONFIG` (دون تخزينها مكشوفة في Git) ومعها معرّفات `id` الثابتة، لأنها مطابقة للأسماء المسجلة داخل جدول `shard_registry`.
- عند الاستعادة، استعد قواعد `database` و`panel` أولاً، ثم تحقق من وصول مستودعات Object Storage، ثم نفّذ **فحص الاتساق** من لوحة الإدارة.

---

## 11. خطوات الترحيل من قاعدة البيانات القديمة (`DATABASE_URL`)

يوفر المشروع أداة مستقلة وآمنة للترحيل لمرة واحدة فقط دون تعديل أو حذف القاعدة القديمة:

`scripts/migrate-legacy-to-storage-config.mjs`

### الخطوة 1: تشغيل الفحص التجريبي (Dry-Run — الافتراضي)

```bash
export STORAGE_CONFIG='{"database":[...],"images":[...],"panel":[...],"panel_images":[...]}'
node scripts/migrate-legacy-to-storage-config.mjs \
  --source-url "postgresql://readonly_user:REPLACE_PASS@old-db.example.invalid:5432/old_salmy?sslmode=require" \
  --dry-run \
  --report /tmp/migration-dry-run.json
```

يمكن أيضاً تمرير رابط المصدر عبر `LEGACY_SOURCE_DATABASE_URL` بدلاً من `--source-url`. لا يقرأ التطبيق التشغيلي هذا المتغير إطلاقاً.

### الخطوة 2: مراجعة التقرير

تأكد من الجداول المكتشفة، أعداد الصفوف، فصل جداول الموقع عن جداول لوحة التحكم، وحجم المرفقات (`content_base64`) المراد رفعها إلى `images`.

### الخطوة 3: تنفيذ الترحيل الفعلي (Idempotent)

```bash
node scripts/migrate-legacy-to-storage-config.mjs \
  --source-url "postgresql://readonly_user:REPLACE_PASS@old-db.example.invalid:5432/old_salmy?sslmode=require" \
  --execute \
  --verify \
  --report /tmp/migration-execute.json
```

### ضمانات الأداة
- **قراءة فقط من المصدر:** لا تنفّذ أي `DELETE` أو `DROP` أو `TRUNCATE` أو `UPDATE` على القاعدة القديمة.
- **منع التكرار (Idempotent):** إعادة التشغيل تستخدم `ON CONFLICT DO NOTHING` ومفاتيح idempotency وإزالة تكرار الوسائط ببصمة SHA-256.
- **الحفاظ على المعرفات والعلاقات والطوابع الزمنية** مع تسجيل كل سجل داخل `shard_registry`.
- **تقرير JSON + ملخص عربي** يقارن أعداد السجلات وبصمات التحقق.

---

## 12. الفرق بين قواعد البيانات PostgreSQL وتخزين الكائنات (S3 / R2 / Object Storage)

| المعيار | PostgreSQL / Neon (`database`, `panel`) | Object Storage (`images`, `panel_images`) |
| --- | --- | --- |
| نوع البيانات | بيانات مهيكلة (مستخدمون، رسائل، جلسات، صلاحيات، إعدادات، بيانات وصفية للمرفقات) | ملفات ثنائية (صور، فيديو، صوت، مستندات، مرفقات) |
| المعاملات والعلاقات | استعلامات SQL ومعاملات محلية داخل الشارد الواحد، وSaga عبر الشاردات | عمليات كائنات مستقلة (`PUT`, `GET`, `HEAD`, `DELETE`) |
| منع التكرار | `idempotency_keys` وقيود `UNIQUE` | بصمة المحتوى `SHA-256` وعدّاد المراجع |
| المصادقة | رابط DSN (`postgresql://...`) مع TLS | `s3_sigv4` أو `bearer` (ممنوع افتراض صلاحيات كتابة عامة) |
| التكلفة والأداء | مخصص للاستعلامات السريعة والبيانات الصغيرة/المتوسطة | مصمم للملفات الكبيرة والتخزين الاقتصادي القابل للتوسع |
