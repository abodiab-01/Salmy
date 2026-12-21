export interface ChatMessage {
  id: string;
  sender: 'them' | 'me';
  text: string;
  time: string;
  read?: boolean;
}

export interface ChatThread {
  id: string;
  name: string;
  initials: string;
  avatar: string;
  subtitle: string;
  replyPool: string[];
  messages: ChatMessage[];
}

export const LIFESTYLE_IMAGE = '/src/assets/images/numio_lifestyle_scene_1797821575077.jpg';

export const INITIAL_THREADS: ChatThread[] = [
  {
    id: 'sara',
    name: 'سارة',
    initials: 'س',
    avatar: '/src/assets/images/hero_avatar_sara_1797821576823.jpg',
    subtitle: 'محادثة خاصة',
    replyPool: [
      'وصلتني الرسالة، ممتاز جداً!',
      'تمام، نلتقي على الموعد الساعة ٥.',
      'أرسلت لك الملف مباشرة في المحادثة.',
    ],
    messages: [
      {
        id: 's1',
        sender: 'them',
        text: 'صباح الخير، هل التصميم النهائي جاهز للمراجعة؟',
        time: '10:14',
      },
      {
        id: 's2',
        sender: 'me',
        text: 'صباح النور، نعم أرسلته الآن بنسخته الخفيفة.',
        time: '10:15',
        read: true,
      },
      {
        id: 's3',
        sender: 'them',
        text: 'واضح وسريع جداً، أحببت بساطة الواجهة.',
        time: '10:16',
      },
    ],
  },
  {
    id: 'omar',
    name: 'عمر',
    initials: 'ع',
    avatar: '/src/assets/images/hero_avatar_omar_1797821575033.jpg',
    subtitle: 'فريق المنتج',
    replyPool: [
      'موافق، أبدأ بتنفيذها الآن.',
      'شكراً لك، كل شيء مرتب وواضح.',
      'سأشارك الملخص مع الجميع مساءً.',
    ],
    messages: [
      {
        id: 'o1',
        sender: 'me',
        text: 'أضفت ملاحظات الاجتماع القادم هنا حتى يراها الجميع.',
        time: '09:40',
        read: true,
      },
      {
        id: 'o2',
        sender: 'them',
        text: 'ممتاز، سأراجعها قبل الساعة الثانية عشرة.',
        time: '09:42',
      },
      {
        id: 'o3',
        sender: 'them',
        text: 'هل نبدأ بمكالمة سريعة اليوم؟',
        time: '09:43',
      },
    ],
  },
  {
    id: 'nadia',
    name: 'نادية',
    initials: 'ن',
    avatar: '/src/assets/images/hero_avatar_nadia_1797821574896.jpg',
    subtitle: 'محادثة خاصة',
    replyPool: [
      'فكرة رائعة، نرتبها هذا الأسبوع.',
      'تم الحفظ، شكراً لمشاركتك!',
      'مناسب جداً، أتطلع لذلك.',
    ],
    messages: [
      {
        id: 'n1',
        sender: 'them',
        text: 'جربت التطبيق على الكمبيوتر والهاتف معاً.',
        time: '18:05',
      },
      {
        id: 'n2',
        sender: 'me',
        text: 'كيف كانت المزامنة بين الجهازين؟',
        time: '18:06',
        read: true,
      },
      {
        id: 'n3',
        sender: 'them',
        text: 'لحظية تماماً بدون أي إعادة تحميل.',
        time: '18:07',
      },
    ],
  },
];

export const CORE_FEATURES = [
  {
    index: '01.',
    title: 'وصول فوري',
    description: 'رسائلك تصل في لحظتها وتبقى متزامنة بين هاتفك وحاسوبك بدون انتظار.',
  },
  {
    index: '02.',
    title: 'خصوصية افتراضية',
    description: 'تشفير كامل من طرف إلى طرف يحفظ محادثاتك وملفاتك لك ولمن تتواصل معهم فقط.',
  },
  {
    index: '03.',
    title: 'واجهة هادئة',
    description: 'تجربة خفيفة بلا إعلانات أو فوضى بصرية، تركز بالكامل على المحادثة.',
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
