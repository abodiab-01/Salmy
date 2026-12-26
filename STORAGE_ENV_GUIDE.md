# دليل إعداد متغير التخزين الموحّد `STORAGE_CONFIG`

يعتمد التطبيق حصرياً على **متغير بيئة واحد فقط** لإعداد جميع قواعد بيانات PostgreSQL ومستودعات Object Storage، وهو:

```
STORAGE_CONFIG
```

لا يقرأ التطبيق أي متغيرات `DATABASE_URL1` أو `OBJECT_STORAGE1` أو `AWS_*` أو `S3_BUCKET` مباشرة من متغيرات البيئة الخارجية، ولا يحتاج لإضافتها في لوحة الاستضافة.

## البنية الدقيقة لـ JSON

```json
{
  "database": {
    "DATABASE_URL1": "postgresql://USER:PASSWORD@HOST_1/DATABASE?sslmode=require",
    "DATABASE_URL2": "postgresql://USER:PASSWORD@HOST_2/DATABASE?sslmode=require"
  },
  "object_storage": {
    "OBJECT_STORAGE1": {
      "AWS_ENDPOINT_URL_S3": "https://endpoint-one.example.com",
      "AWS_ACCESS_KEY_ID": "ACCESS_KEY_1",
      "AWS_SECRET_ACCESS_KEY": "SECRET_KEY_1",
      "AWS_REGION": "eu-west-1",
      "S3_BUCKET": "site-media-01"
    },
    "OBJECT_STORAGE2": {
      "AWS_ENDPOINT_URL_S3": "https://endpoint-two.example.com",
      "AWS_ACCESS_KEY_ID": "ACCESS_KEY_2",
      "AWS_SECRET_ACCESS_KEY": "SECRET_KEY_2",
      "AWS_REGION": "eu-west-1",
      "S3_BUCKET": "site-media-01"
    }
  }
}
```

## قواعد الاكتشاف والتحقق

1. **قسم `database` (PostgreSQL):**
   - تُقبل المفاتيح المطابقة للنمط `DATABASE_URL1`, `DATABASE_URL2`, ..., `DATABASE_URL<N>` بدون حد أقصى ومع السماح بالفجوات (مثلاً `DATABASE_URL100` يعمل وحده دون الحاجة للأرقام السابقة).
   - القيمة هي رابط PostgreSQL فقط (`postgresql://` أو `postgres://`).
2. **قسم `object_storage` (Object Storage):**
   - تُقبل المفاتيح المطابقة للنمط `OBJECT_STORAGE1`, `OBJECT_STORAGE2`, ..., `OBJECT_STORAGE<N>` بدون حد أقصى ومع السماح بالفجوات (مثلاً `OBJECT_STORAGE100`).
   - يجب أن يحتوي كل مستودع حصرياً على الحقول الخمسة:
     - `AWS_ENDPOINT_URL_S3`
     - `AWS_ACCESS_KEY_ID`
     - `AWS_SECRET_ACCESS_KEY`
     - `AWS_REGION`
     - `S3_BUCKET`
   - لا يُستكمل أي حقل ناقص من متغيرات البيئة الخارجية ولا يُستعار من مستودع آخر.
   - يمكن لمستودعين مستقلين مشاركة نفس اسم `S3_BUCKET` (مثل `site-media-01`) ويتتبع `ShardRegistry` موقع كل ملف بدقة.
3. **الأمان:**
   - تُخفى كلمات المرور ومفاتيح AWS بالكامل من واجهات API ولوحة الإدارة وسجلات الخادم.
   - لا تضع بيانات اعتماد حقيقية داخل Git أو ملفات الأمثلة.
