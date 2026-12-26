# دليل الإعداد والتشغيل (`STORAGE_CONFIG` + Object Storage)

تم توحيد إعدادات التخزين في التطبيق بحيث:
- **`STORAGE_CONFIG`** (JSON) هو المصدر **الوحيد والحصري** لقواعد PostgreSQL الخمس (`database`: `site-db-1..3` و`panel`: `panel-db-1..2`) وبيانات التعريف غير السرية لمستودعات الوسائط.
- **متغيرات البيئة الـ 25** (`AWS_ENDPOINT_URL_S3_{1..5}`، `AWS_ACCESS_KEY_ID_{1..5}`، `AWS_SECRET_ACCESS_KEY_{1..5}`، `AWS_REGION_{1..5}`، `S3_BUCKET_{1..5}`) هي المصدر **الوحيد والحصري** لمستودعات Object Storage الخمسة (`1..3` لـ `images` و`4..5` لـ `panel_images`).

لا يوجد أي استخدام أو رجوع تلقائي لـ `DATABASE_URL` أو `DATABASE_URL_1..5` أو أي متغيرات PostgreSQL قديمة.

## الملفات المرجعية
- `STORAGE_CONFIG.template.json` — قالب JSON الكامل لقواعد PostgreSQL الخمس وبيانات تعريف الوسائط.
- `.env.storage.example` — متغيرات Object Storage الـ 25 فقط (باستخدام `S3_BUCKET_1..5=site-media-01`).
- `.env.example` — متغيرات تشغيل التطبيق الأساسية دون أي متغيرات PostgreSQL منفصلة.
- `STORAGE_CONFIG_GUIDE.md` — الدليل العملي الكامل (التحقق، العزل، Path-Style S3، التوسع، وتدوير المفاتيح).

## التحقق السريع بعد ضبط الأسرار
1. تأكد من استجابة `GET /api/health` بـ `configSource: "hybrid"` و`architectureMode: "sharded"`.
2. من لوحة الإدارة (`AdminShardingSection`) نفّذ: **فحص الاتصال** ← **فحص البنية (تجريبي)** ← **إنشاء العناصر المفقودة فقط** ← **فحص الاتساق**.

## أداة الترحيل الاختيارية (CLI فقط)
لنقل بيانات من قاعدة قديمة معزولة إلى `STORAGE_CONFIG` دون المساس بالمصدر، استخدم `scripts/migrate-legacy-to-storage-config.mjs` بتمرير `--source-url` صراحةً (لا يُقرأ من التطبيق التشغيلي) مع `--dry-run` افتراضياً قبل `--execute --verify`.
