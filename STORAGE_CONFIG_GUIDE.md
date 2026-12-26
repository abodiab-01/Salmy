# دليل إعداد ملفات التخزين والإتصال الإنتاجية (`STORAGE_CONFIG`)

يعتمد هذا الدليل بشكل كامل على **الكود الفعلي الحالي** في المشروع دون افتراض صيغة جديدة ودون تغيير منطق التخزين أو التوزيع الأفقي:

- `server/sharding/storageConfig.ts` (المخطط الصارم والتحقق عبر Zod `parseStorageConfig`)
- `server/sharding/databaseManager.ts` (قراءة `process.env.STORAGE_CONFIG` حصرياً)
- `server/sharding/mediaStorage.ts` (رفع وقراءة وحذف الكائنات عبر HTTP `PUT`/`HEAD`/`GET`/`DELETE`)
- `server/sharding/s3Auth.ts` (توقيع AWS Signature Version 4 `s3_sigv4` و`bearer`)
- `server/workerEnv.ts` (تمرير `STORAGE_CONFIG` فقط للـ Worker دون `DATABASE_URL`)

> **تحذير أمني:** لا تضع أي روابط PostgreSQL حقيقية أو مفاتيح `AWS_ACCESS_KEY_ID` أو `AWS_SECRET_ACCESS_KEY` داخل Git أو داخل هذا الدليل أو داخل `STORAGE_CONFIG.template.json` أو `.env.storage.example`.

---

## الصيغة الفعلية التي يتوقعها التطبيق حالياً

يقرأ التطبيق متغير بيئة **واحد فقط** هو: `STORAGE_CONFIG` (نص JSON صالح)، ولا يقرأ المتغيرات المنفصلة (`SITE_DB_*`, `SITE_IMAGES_*`, `PANEL_DB_*`, `PANEL_IMAGES_*`) تلقائياً في الكود الحالي، ولا يستخدم `DATABASE_URL` كـ fallback.

المفاتيح العليا المقبولة في `STORAGE_CONFIG` هي 4 مصفوفات فقط:
- `database` → تُربط داخلياً بـ `site_data` (PostgreSQL فقط)
- `images` → تُربط داخلياً بـ `site_media` (Object Storage فقط)
- `panel` → تُربط داخلياً بـ `panel_data` (PostgreSQL فقط)
- `panel_images` → تُربط داخلياً بـ `panel_media` (Object Storage فقط)

الحقول الفعلية المقبولة لكل عنصر داخل المصفوفات (`entryObjectSchema` في `server/sharding/storageConfig.ts`):

| الحقل | إلزامي؟ | القيود الفعلية في الكود | ملاحظة |
| --- | --- | --- | --- |
| `id` | اختياري (موصى به) | نص `1..64` حرف | يثبّت هوية العقدة داخل `shard_registry` |
| `url` | **نعم** | نص غير فارغ يبدأ ببروتوكول مطابق لنوع المجموعة | لقواعد البيانات: `postgres://` أو `postgresql://`. للوسائط: `https://` أو `http://` (عملياً للإنتاج يجب `https://` لأن `mediaStorage.ts` ينفّذ `fetch()` مباشر) |
| `label` | اختياري | نص حتى `80` حرف | اسم وصفي يظهر في لوحة الإدارة |
| `region` | اختياري | نص حتى `40` حرف | وصف الإقليم في لوحة المراقبة |
| `weight` | اختياري | رقم `0.1..100` (افتراضي `1`) | يتحكم بنسبة Virtual Shards على العقدة |
| `enabled` | اختياري | `true` / `false` (افتراضي `true`) | `false` يضع العقدة في وضع التفريغ (`draining`) |
| `auth` | للوسائط فقط | يُرفض نهائياً على `database` و`panel` | يقبل `type: "none"` أو `"bearer"` أو `"s3_sigv4"` |

حقول `auth` عند استخدام `type: "s3_sigv4"` (من `s3Auth.ts` و`storageConfig.ts`):
- `type`: `"s3_sigv4"` (إلزامي)
- `accessKeyId`: نص غير فارغ (إلزامي)
- `secretAccessKey`: نص غير فارغ (إلزامي)
- `region`: نص غير فارغ (إلزامي)
- `service`: اختياري (الافتراضي `"s3"`)
- `sessionToken`: اختياري (للمفاتيح المؤقتة)

> **ملاحظة حاسمة:** لا يحتوي المخطط الحالي على حقل `bucket` منفصل! يتم دمج اسم الـ Bucket مباشرة داخل `url` في `STORAGE_CONFIG`. كما يقبل `storageConfig.ts` البادئتين `s3://` و`r2://` عند التحقق الشكلي، لكن `mediaStorage.ts` ينفّذ طلبات HTTP مباشرة عبر `fetch()`، لذا يجب في الإنتاج استخدام **`https://`** دائماً.

---

## 1. وظيفة كل مجموعة (10 وجهات تخزين معزولة)

| المجموعة | العدد | النوع | المعرفات في القالب | الوظيفة |
| --- | --- | --- | --- | --- |
| `database` | 3 | PostgreSQL | `site-db-1`, `site-db-2`, `site-db-3` | كافة بيانات الموقع (المستخدمون، الجلسات، المحادثات، الرسائل، المجموعات، المكالمات، الحظر، الإعدادات، والبيانات الوصفية للمرفقات) |
| `images` | 3 | Object Storage (S3) | `site-images-1`, `site-images-2`, `site-images-3` | ملفات وصور ومرفقات الموقع الفعلية مع إزالة التكرار ببصمة SHA-256 |
| `panel` | 2 | PostgreSQL | `panel-db-1`, `panel-db-2` | بيانات لوحة التحكم فقط (بيانات دخول الإدارة، `admin_audit_logs`، `admin_trash_items`) |
| `panel_images` | 2 | Object Storage (S3) | `panel-images-1`, `panel-images-2` | ملفات وصور ومرفقات لوحة التحكم فقط |

الإجمالي: **5 قواعد PostgreSQL** + **5 مستودعات Object Storage** = **10 وجهات تخزين**، ولا يتم خلط أي بيانات بين الموقع ولوحة التحكم.

---

## 2. وظيفة كل متغير في `.env.storage.example`

- **لقواعد PostgreSQL (5 متغيرات):**
  - `SITE_DB_{1..3}_DATABASE_URL` و`PANEL_DB_{1..2}_DATABASE_URL`: رابط الاتصال الكامل بصيغة `postgresql://USER:PASSWORD@HOST:PORT/DB?sslmode=require`.
- **لمستودعات S3 (25 متغيراً — 5 لكل مستودع):**
  - `*_AWS_ENDPOINT_URL_S3`: رابط نقطة نهاية S3 عبر `https://` بدون `/` زائدة في النهاية.
  - `*_AWS_ACCESS_KEY_ID`: معرّف مفتاح الوصول (`auth.accessKeyId`).
  - `*_AWS_SECRET_ACCESS_KEY`: المفتاح السري (`auth.secretAccessKey`).
  - `*_AWS_REGION`: إقليم المستودع مثل `eu-central-1` أو `auto` لـ Cloudflare R2 (`region` و`auth.region`).
  - `*_S3_BUCKET`: اسم الـ Bucket المخصص لهذا المستودع وحده (يُدمج داخل `url`).

---

## 3. أين تضع رابط PostgreSQL؟

داخل `STORAGE_CONFIG` تحت المجموعة المناسبة (`database` لبيانات الموقع، أو `panel` لبيانات لوحة التحكم) في الحقل **`url`**:

- `SITE_DB_1_DATABASE_URL` ← `database[0].url` (`id: "site-db-1"`)
- `SITE_DB_2_DATABASE_URL` ← `database[1].url` (`id: "site-db-2"`)
- `SITE_DB_3_DATABASE_URL` ← `database[2].url` (`id: "site-db-3"`)
- `PANEL_DB_1_DATABASE_URL` ← `panel[0].url` (`id: "panel-db-1"`)
- `PANEL_DB_2_DATABASE_URL` ← `panel[1].url` (`id: "panel-db-2"`)

لا تضع حقل `auth` داخل عناصر `database` أو `panel`، لأن `parseStorageConfig()` يرفضه بخطأ صريح.

---

## 4. أين تضع بيانات S3؟

داخل `STORAGE_CONFIG` تحت `images` (لملفات الموقع) أو `panel_images` (لملفات لوحة التحكم)، وفق التطابق التالي:

| المتغير في `.env.storage.example` | الموضع في `STORAGE_CONFIG` |
| --- | --- |
| `*_AWS_ENDPOINT_URL_S3` + `*_S3_BUCKET` | `url` |
| `*_AWS_ACCESS_KEY_ID` | `auth.accessKeyId` |
| `*_AWS_SECRET_ACCESS_KEY` | `auth.secretAccessKey` |
| `*_AWS_REGION` | `region` و`auth.region` |
| ثابت | `auth.type: "s3_sigv4"` و`auth.service: "s3"` |

---

## 5. كيف تربط كل Bucket بالمستودع الصحيح؟

لأن `mediaStorage.ts` يبني رابط الكائن بالصيغة:
`${url بدون شرطة مائلة أخيرة}/${storageKey}`

توجد طريقتان متوافقتان مع الكود الحالي:

1. **Path-Style (مناسبة لـ R2 / MinIO / أغلب مزوّدي S3-compatible):**
   `https://YOUR_S3_ENDPOINT/YOUR_BUCKET_NAME`
   مثال: `https://ACCOUNT_ID.r2.cloudflarestorage.com/site-images-1-bucket`
2. **Virtual-Hosted-Style (مناسبة لـ AWS S3):**
   `https://YOUR_BUCKET_NAME.s3.YOUR_REGION.amazonaws.com`

احرص على أن يكون لكل واحد من المستودعات الخمسة:
- `url` فريد مختلف (لأن `parseStorageConfig()` يتجاهل الروابط المكررة داخل نفس المجموعة مع تحذير).
- **Bucket مستقل** ومفتاح وصول مقيّد بصلاحيات هذا الـ Bucket وحده.

---

## 6. كيفية ضبط Secrets في بيئة الاستضافة

1. انسخ بنية `STORAGE_CONFIG.template.json` إلى محرّر محلي آمن خارج Git.
2. استبدل كل Placeholder بقيمتك الإنتاجية الحقيقية، مع الإبقاء على `id` كما هو (`site-db-1` ... `panel-images-2`).
3. اضغط JSON في سطر واحد (Minified) دون مسافات زائدة أو أسطر جديدة.
4. أضفه كمتغير سري (Secret) باسم **`STORAGE_CONFIG`** في لوحة بيئة الاستضافة (Render / Cloud Run / Cloudflare Workers Secrets / Docker Secrets / Kubernetes Secret).
5. **لا تحفظ** النسخة المملوءة بالأسرار داخل المستودع، وتأكد من عدم ضبط `DATABASE_URL` القديم كبديل.

*(اختياري)* إذا أردت مستقبلاً تمرير الـ 30 متغيراً المنفصلة مباشرة في الاستضافة، فإن الكود الحالي لا يدعم ذلك بعد؛ يلزم إضافة محوّل اختياري بسيط (مثل `scripts/build-storage-config.mjs` أو دالة تجميع قبل `parseStorageConfig()`) يبني JSON `STORAGE_CONFIG` عند غيابه مع إبقاء الصيغة الحالية كما هي دون تغيير منطق Sharding.

---

## 7. كيفية اختبار الاتصالات بعد الإعداد

بعد ضبط `STORAGE_CONFIG` الحقيقي وإعادة تشغيل الخادم:

1. **فحص الصحة السريع:** افتح `GET /api/health` وتأكد من:
   - `databaseConfigured: true`
   - `storageConfigured: true`
   - `panelConfigured: true`
   - `configSource: "storage_config"`
   - `architectureMode: "sharded"`
2. **فحص من لوحة الإدارة (`AdminShardingSection`):**
   - اضغط **فحص الاتصال** للتأكد من أن العقد العشر كلها `healthy` دون أخطاء مصادقة أو TLS.
   - اضغط **فحص البنية (تجريبي)** ثم **إنشاء العناصر المفقودة فقط** على قواعد PostgreSQL الخمس.
   - اضغط **فحص الاتساق** للتأكد من سلامة `shard_registry`.
3. **تأكد من الأمان:** تحقق من أن لوحة الإدارة و`/api/health` لا تعرض أي كلمات مرور أو مفاتيح S3 (يقوم `redactEndpoint()` و`buildSafeStorageConfigSummary()` بإخفائها تلقائياً).

---

## 8. كيفية التأكد من عدم اختلاط تخزين الموقع مع لوحة التحكم

1. **على مستوى الروابط والمستخدمين:** استخدم قواعد PostgreSQL مختلفة أو مستخدمي/قواعد بيانات منفصلة تماماً بين `database` و`panel`، وBuckets منفصلة بصلاحيات IAM مستقلة بين `images` و`panel_images`.
2. **على مستوى الكود الحالي:**
   - `server/sharding/databaseManager.ts` و`registry.ts` يعزلان `site_data`/`site_media` عن `panel_data`/`panel_media` ولا يستخدمان `panel_data` كاحتياطي لسجل `site_data`.
   - `schemaInspector.ts` يفحص وجود أي جداول إدارية داخل `site_data` ويُصدر تحذيراً دون حذف أي شيء.
3. **التحقق العملي:** بعد التشغيل، راجع مستكشف `Shard Registry` في لوحة الإدارة وتأكد من أن كل سجل `panel_data` أو `panel_media` مرتبط حصراً بعقدة تبدأ بـ `panel-db-*` أو `panel-images-*`، وكل سجل موقع مرتبط بـ `site-db-*` أو `site-images-*`.

---

## 9. كيفية إضافة مستودع أو قاعدة جديدة مستقبلاً (Scale-Out)

1. أنشئ المورد الجديد (قاعدة PostgreSQL أو Bucket S3 بمفاتيح وصول خاصة به).
2. أضف عنصراً جديداً في نهاية المصفوفة المناسبة (`database`, `images`, `panel`, أو `panel_images`) بـ `id` فريد جديد (مثل `site-db-4` أو `site-images-4`) مع `weight: 1` و`enabled: true`.
3. **لا تغيّر** `id` لأي عقدة قديمة حتى لا تتأثر مواقع السجلات في `shard_registry`.
4. حدّث السر `STORAGE_CONFIG` وأعد تشغيل الخدمة، ثم شغّل **فحص الاتصال** ← **إنشاء العناصر المفقودة فقط** ← **خطة توزيع تجريبية (Dry-Run)** قبل تنفيذ أي إعادة توازن.

---

## 10. كيفية تدوير مفاتيح الوصول (Key Rotation) دون كشفها

- **لمستودعات S3:**
  1. أنشئ زوج مفاتيح ثانٍ (Access Key + Secret Key) في مزوّد التخزين مع إبقاء المفتاح القديم فعالاً مؤقتاً.
  2. حدّث `auth.accessKeyId` و`auth.secretAccessKey` لنفس العنصر داخل `STORAGE_CONFIG` **مع تثبيت نفس `id` ونفس `url`**.
  3. أعد تشغيل الخدمة وتحقق عبر **فحص الاتصال** وتجربة قراءة/رفع ملف.
  4. عطّل ثم احذف المفتاح القديم من مزوّد التخزين.
- **لقواعد PostgreSQL:**
  1. أنشئ دور/كلمة مرور جديدة أو فعّل كلمة المرور المدوّرة لدى المزوّد.
  2. حدّث `url` فقط في `STORAGE_CONFIG` مع إبقاء `id` ثابتاً.
  3. أعد تشغيل الخدمة وتحقق من نجاح **فحص الاتصال** ومن عدم ظهور أي أسرار في السجلات (المحلّل يحجب كلمات المرور في كل رسائل الخطأ تلقائياً).
