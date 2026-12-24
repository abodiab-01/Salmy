export const HERO_MONOLITH_IMAGE = '/src/assets/images/numio_hero_monolith_1798131971506.jpg';
export const AUTH_EDITORIAL_IMAGE = '/src/assets/images/numio_auth_editorial_1798131970028.jpg';
export const LIFESTYLE_IMAGE = '/src/assets/images/numio_lifestyle_editorial_1798131970704.jpg';

export const CORE_FEATURES = [
  {
    index: '01.',
    title: 'هوية رقمية مستقلة',
    description: 'رقم Numio من 11 رقماً يغنيك عن مشاركة شريحة هاتفك أو بريدك مع الغرباء.',
  },
  {
    index: '02.',
    title: 'مكالمات ورسائل مباشرة',
    description: 'مراسلة لحظية ومكالمات صوتية وفيديو من نفس النافذة وبمزامنة فورية بين أجهزتك.',
  },
  {
    index: '03.',
    title: 'بداية نظيفة بالكامل',
    description: 'لا توجد محادثات افتراضية أو جهات اتصال تجريبية أو إعلانات تشتت انتباهك.',
  },
];

export const COUNTRY_CODES = [
  { code: '+966', label: 'السعودية' },
  { code: '+971', label: 'الإمارات' },
  { code: '+20', label: 'مصر' },
  { code: '+962', label: 'الأردن' },
  { code: '+965', label: 'الكويت' },
  { code: '+974', label: 'قطر' },
  { code: '+212', label: 'المغرب' },
  { code: '+44', label: 'المملكة المتحدة' },
  { code: '+1', label: 'الولايات المتحدة' },
];

export type InfoModalType = 'privacy' | 'terms' | 'help' | 'download';

export interface InfoModalContent {
  title: string;
  lead: string;
  items: { heading: string; body: string }[];
}

export const INFO_MODAL_CONTENT: Record<InfoModalType, InfoModalContent> = {
  privacy: {
    title: 'الخصوصية في Numio',
    lead: 'صُمم Numio ليكون مساحة تواصل خاصة لا تعتمد على بيع بياناتك أو تتبع نشاطك.',
    items: [
      {
        heading: 'تشفير من طرف إلى طرف',
        body: 'لا يمكن لأي طرف ثالث قراءة رسائلك النصية أو مرفقاتك، حتى خوادمنا لا تحتفظ بمفاتيح فك التشفير.',
      },
      {
        heading: 'بيانات أقل ما يمكن',
        body: 'نطلب فقط ما يلزم لإنشاء حسابك وربط أجهزتك بشكل آمن، دون إعلانات موجهة.',
      },
      {
        heading: 'تحكم كامل بالحساب',
        body: 'يمكنك تصدير إعداداتك أو حذف حسابك ومحادثاتك نهائياً في أي وقت بخطوة واحدة.',
      },
    ],
  },
  terms: {
    title: 'شروط الاستخدام',
    lead: 'شروط واضحة ومختصرة تضمن تجربة آمنة ومريحة للجميع.',
    items: [
      {
        heading: 'الاستخدام المسؤول',
        body: 'يُستخدم Numio للتواصل الشخصي والمهني المشروع مع احترام خصوصية الآخرين.',
      },
      {
        heading: 'ملكية المحتوى',
        body: 'جميع رسائلك وملفاتك تبقى ملكك بالكامل، ولا نستخدمها لأي أغراض تجارية.',
      },
      {
        heading: 'التحديثات',
        body: 'نحدّث التطبيق باستمرار لتحسين الأداء والأمان مع إشعار مسبق بأي تغيير مهم في الشروط.',
      },
    ],
  },
  help: {
    title: 'مركز المساعدة',
    lead: 'إجابات سريعة على أكثر الأسئلة شيوعاً حول استخدام Numio.',
    items: [
      {
        heading: 'كيف أربط جهازاً جديداً؟',
        body: 'افتح الإعدادات في هاتفك، اختر الأجهزة المرتبطة، ثم سجّل الدخول بنفس الرقم أو البريد.',
      },
      {
        heading: 'هل التطبيق مجاني؟',
        body: 'نعم، المراسلة الفردية والجماعية ومشاركة الملفات الأساسية متاحة مجاناً للجميع.',
      },
      {
        heading: 'التواصل مع الدعم',
        body: 'يمكنك مراسلة فريق الدعم عبر البريد support@numio.app على مدار أيام الأسبوع.',
      },
    ],
  },
  download: {
    title: 'تحميل Numio',
    lead: 'استخدم Numio على جميع أجهزتك بمزامنة فورية وواجهة واحدة متناسقة.',
    items: [
      {
        heading: 'الهاتف المحمول',
        body: 'متاح لنظامي iOS 16 فأحدث و Android 11 فأحدث بحجم خفيف وأداء موفر للبطارية.',
      },
      {
        heading: 'سطح المكتب',
        body: 'تطبيق أصلي لأنظمة macOS و Windows مع اختصارات لوحة المفاتيح وإشعارات هادئة.',
      },
      {
        heading: 'المتصفح',
        body: 'يمكنك بدء المحادثة مباشرة عبر الويب من أي متصفح حديث بعد تسجيل الدخول.',
      },
    ],
  },
};
