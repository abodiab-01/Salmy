# دليل إعداد نظام التخزين النهائي (`STORAGE_CONFIG` + متغيرات Object Storage)

يعتمد النظام حالياً على مصدرين مركزيين معزولين تتم قراءتهما وتجميعهما والتحقق منهما في طبقة واحدة فقط (`buildStorageConfig()` داخل `server/sharding/storageConfig.ts`):

1. **`STORAGE_CONFIG` (JSON):** المصدر **الوحيد والحصري** لقواعد PostgreSQL الخمس (`database`: `site-db-1..3`، `panel`: `panel-db-1..2`)، بالإضافة إلى بيانات التعريف غير السرية لمستودعات الوسائط (`id`, `envSlot`, `label`, `weight`, `enabled`).
2. **متغيرات البيئة الـ 25 الخاصة بـ Object Storage:** المصدر **الوحيد والحصري** للـ `endpoint` والمفاتيح السرية و`region` و`bucket` للمستودعات الخمسة (`AWS_*_1..5` + `S3_BUCKET_1..5`).

> **لا يوجد أي دعم أو رجوع تلقائي لـ `DATABASE_URL` أو `DATABASE_URL_1..5` أو أي متغيرات PostgreSQL منفصلة في المشروع.**

---

## توزيع المستودعات على المجموعات الأربع

| المجموعة | المصفوفة / المصدر | الوجهات | الدور |
| --- | --- | --- | --- |
| `site_data` (`database`) | `STORAGE_CONFIG.database` | `site-db-1`, `site-db-2`, `site-db-3` | بيانات الموقع (Sharding أفقي بدون Replication) |
| `panel_data` (`panel`) | `STORAGE_CONFIG.panel` | `panel-db-1`, `panel-db-2` | بيانات لوحة التحكم المعزولة تماماً |
| `site_media` (`images`) | متغيرات البيئة `1`, `2`, `3` | `site-images-1`, `site-images-2`, `site-images-3` | صور وملفات الموقع (`site-media-01`) |
| `panel_media` (`panel_images`) | متغيرات البيئة `4`, `5` | `panel-images-1`, `panel-images-2` | صور ومرفقات لوحة التحكم (`site-media-01`) |

---

## 1. إعداد `STORAGE_CONFIG` (قواعد PostgreSQL الخمس)

استخدم **`STORAGE_CONFIG.template.json`** كمثال مطابق تماماً للمخطط الحالي:

```json
{
  "database": [
    {
      "id": "site-db-1",
      "label": "Site Database 1 (site-db-1)",
      "url": "postgresql://YOUR_USER_1:YOUR_PASSWORD_1@YOUR_HOST_1:5432/YOUR_DB_1?sslmode=require",
      "region": "YOUR_REGION_1",
      "weight": 1,
      "enabled": true
    },
    {
      "id": "site-db-2",
      "label": "Site Database 2 (site-db-2)",
      "url": "postgresql://YOUR_USER_2:YOUR_PASSWORD_2@YOUR_HOST_2:5432/YOUR_DB_2?sslmode=require",
      "region": "YOUR_REGION_2",
      "weight": 1,
      "enabled": true
    },
    {
      "id": "site-db-3",
      "label": "Site Database 3 (site-db-3)",
      "url": "postgresql://YOUR_USER_3:YOUR_PASSWORD_3@YOUR_HOST_3:5432/YOUR_DB_3?sslmode=require",
      "region": "YOUR_REGION_3",
      "weight": 1,
      "enabled": true
    }
  ],
  "panel": [
    {
      "id": "panel-db-1",
      "label": "Panel Database 1 (panel-db-1)",
      "url": "postgresql://YOUR_PANEL_USER_1:YOUR_PANEL_PASS_1@YOUR_PANEL_HOST_1:5432/YOUR_PANEL_DB_1?sslmode=require",
      "region": "YOUR_PANEL_REGION_1",
      "weight": 1,
      "enabled": true
    },
    {
      "id": "panel-db-2",
      "label": "Panel Database 2 (panel-db-2)",
      "url": "postgresql://YOUR_PANEL_USER_2:YOUR_PANEL_PASS_2@YOUR_PANEL_HOST_2:5432/YOUR_PANEL_DB_2?sslmode=require",
      "region": "YOUR_PANEL_REGION_2",
      "weight": 1,
      "enabled": true
    }
  ],
  "images": [
    { "id": "site-images-1", "envSlot": 1, "label": "Site Images 1 (site-images-1)", "weight": 1, "enabled": true },
    { "id": "site-images-2", "envSlot": 2, "label": "Site Images 2 (site-images-2)", "weight": 1, "enabled": true },
    { "id": "site-images-3", "envSlot": 3, "label": "Site Images 3 (site-images-3)", "weight": 1, "enabled": true }
  ],
  "panel_images": [
    { "id": "panel-images-1", "envSlot": 4, "label": "Panel Images 1 (panel-images-1)", "weight": 1, "enabled": true },
    { "id": "panel-images-2", "envSlot": 5, "label": "Panel Images 2 (panel-images-2)", "weight": 1, "enabled": true }
  ]
}
```

**قواعد التحقق الصارمة:**
- يُرفض أي `auth` داخل `database` أو `panel`.
- يُرفض وضع أي رابط (`url`) أو مفتاح (`auth`, `accessKeyId`, `secretAccessKey`, `token`) داخل `images` أو `panel_images` في JSON.
- الحقل `envSlot` داخل `images` يقبل `1` أو `2` أو `3` فقط، وداخل `panel_images` يقبل `4` أو `5` فقط.

---

## 2. إعداد متغيرات Object Storage الـ 25

راجع **`.env.storage.example`** واضبط المتغيرات كـ Secrets في بيئة الاستضافة:

- **المستودعات 1..3 (`images`):** `AWS_ENDPOINT_URL_S3_{1..3}`، `AWS_ACCESS_KEY_ID_{1..3}`، `AWS_SECRET_ACCESS_KEY_{1..3}`، `AWS_REGION_{1..3}`، `S3_BUCKET_{1..3}=site-media-01`.
- **المستودعات 4..5 (`panel_images`):** `AWS_ENDPOINT_URL_S3_{4..5}`، `AWS_ACCESS_KEY_ID_{4..5}`، `AWS_SECRET_ACCESS_KEY_{4..5}`، `AWS_REGION_{4..5}`، `S3_BUCKET_{4..5}=site-media-01`.

**ملاحظات تقنية مهمة:**
- جميع المستودعات الخمسة تستخدم اسم Bucket نفسه (`site-media-01`) مع بقاء كل مستودع مستقلاً تماماً عبر `endpoint` و`credentials` و`region` الخاصة به.
- تقوم الدالة `buildObjectStorageUrl()` ببناء رابط **Path-Style** (`https://ENDPOINT/BUCKET`) تلقائياً وتمنع تكرار اسم الـ Bucket إذا كان موجوداً مسبقاً داخل `AWS_ENDPOINT_URL_S3_N`.
- إذا ضُبط جزء فقط من متغيرات مستودع معين (مثلاً 3 من 5)، يُرفض إعداد تلك المجموعة بالكامل مع رسالة توضّح **أسماء** المتغيرات الناقصة فقط دون طباعة أي قيم سرية.

---

## 3. ضبط الأسرار واختبار الاتصالات وتدوير المفاتيح

1. اضبط `STORAGE_CONFIG` مضغوطاً في سطر JSON واحد كـ Secret في بيئة الاستضافة، ومعه متغيرات Object Storage الـ 25 كـ Secrets مستقلة.
2. بعد التشغيل، افحص `GET /api/health` وتأكد من `databaseConfigured: true` و`storageConfigured: true` و`panelConfigured: true` و`configSource: "hybrid"`.
3. من لوحة الإدارة (`AdminShardingSection`)، اضغط **فحص الاتصال** ثم **إنشاء العناصر المفقودة فقط** ثم **فحص الاتساق**.
4. **تدوير مفاتيح S3:** بدّل `AWS_ACCESS_KEY_ID_N` و`AWS_SECRET_ACCESS_KEY_N` في Secrets الاستضافة فقط مع الإبقاء على `id` و`envSlot` ثابتين، ثم أعد تشغيل الخدمة.
5. **تدوير كلمة مرور PostgreSQL:** عدّل `url` فقط داخل `STORAGE_CONFIG` مع الإبقاء على `id` ثابتاً، ثم أعد تشغيل الخدمة.
6. **العزل:** تتأكد المنظومة برمجياً من أن `site_data` و`site_media` لا تستخدم أبداً قواعد أو مستودعات `panel_data` و`panel_media`.
