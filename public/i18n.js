/* BOR AI multilingual UI. User-selected locale is shared with the chat API. */
(() => {
  "use strict";
  const STORAGE_KEY = "borai-language-preference";
  const locales = {
    en: { label:"English", dir:"ltr", messages:{
      "Memuat BOR AI…":"Loading BOR AI…","Navigasi":"Navigation","Cari percakapan":"Search conversations","Chat baru":"New chat","Percakapan":"Conversations","Lihat arsip":"View archive","Penggunaan":"Usage","Penggunaan hari ini":"Today's usage","Integrasi":"Integrations","Memori":"Memory","Tentang BOR AI":"About BOR AI","Hapus semua riwayat":"Delete all history","Berpikir lebih jernih. Bekerja lebih terarah.":"Think smarter. Do more.","Ruang kerja AI terpadu untuk riset, analisis, penulisan, dan pengembangan.":"One AI workspace for research, analysis, writing, and building.","Perencanaan strategis":"Strategic planning","Susun prioritas dan langkah eksekusi":"Set priorities and define execution steps","Analisis mendalam":"In-depth analysis","Evaluasi opsi, risiko, dan trade-off":"Evaluate options, risks, and trade-offs","Pengembangan ide":"Idea development","Ubah gagasan menjadi konsep konkret":"Turn ideas into concrete concepts","Engineering & coding":"Engineering & coding","Review, debugging, dan solusi teknis":"Reviews, debugging, and technical solutions","Kirim pesan ke BOR AI…":"Message BOR AI…","Kirim pesan":"Send message","Hentikan generasi":"Stop generating","Enter = baris baru · tekan ↑ untuk kirim":"Enter = new line · press ↑ to send","Layanan aktif":"Service online","Terhubung ke BOR AI":"Connected to BOR AI","Layanan tidak aktif":"Service unavailable","Status tidak siap":"Service not ready","Email":"Email","Buat draft email":"Create email draft","Siapkan draft di chat":"Prepare draft in chat","Generator Draft Email":"Email draft generator","Penerima (opsional)":"Recipient (optional)","Subjek (opsional)":"Subject (optional)","Tujuan / konteks *":"Purpose / context *","Poin penting (opsional)":"Key points (optional)","Profesional":"Professional","Formal":"Formal","Ramah":"Friendly","Persuasif":"Persuasive","Singkat dan langsung":"Brief and direct","Bahasa":"Language","Lihat proses multi-agent":"View multi-agent process","Salin":"Copy","Teks":"Text","Buat ulang":"Regenerate","Edit & kirim":"Edit & send","Apakah jawaban ini membantu?":"Was this answer helpful?","Kirim feedback":"Send feedback","Hubungkan akun GitHub":"Connect GitHub account","Putuskan koneksi":"Disconnect","Tutup integrasi":"Close integrations","Cari repository":"Search repositories","Semua":"All","Memuat repository…":"Loading repositories…","Pilih repository untuk melihat detailnya.":"Select a repository to view its details.","Belum ada yang tersimpan.":"Nothing saved yet.","Hapus semua memori":"Delete all memories","Tersimpan":"Saved","Akun Google":"Google account","Lanjutkan dengan Google":"Continue with Google","Lanjutkan sebagai Guest":"Continue as Guest","AI dapat membuat kesalahan. Periksa kembali informasi penting sebelum mengambil keputusan.":"AI can make mistakes. Verify important information before making decisions.",
      "Tambah ke chat":"Add to chat","Unggah file atau foto":"Upload a file or photo","Ganti lampiran":"Replace attachment","Buat gambar":"Create image","Edit gambar":"Edit image","Hapus mode gambar":"Clear image mode",
      "BOR AI membutuhkan JavaScript untuk berjalan.":"BOR AI requires JavaScript to run.",
      "Riset, analisis, ide, coding, dan perencanaan bersama asisten AI multi-agent.":"Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.",
      "Coba muat Google Sign-In lagi":"Try Google Sign-In again",
      "Periksa status akun lagi":"Check account status again",
      "riwayat chat tersimpan di server dan hanya ditampilkan untuk akun Anda. Bisa dihapus kapan saja.":"chat history is stored on the server and only shown to your account. You can delete it anytime.",
      "tanpa akun. Chat tidak disimpan dan hilang saat halaman dimuat ulang.":"no account required. Chats are not saved and disappear when the page reloads.",
      "Pesan Anda diproses oleh layanan AI. Jangan mengirim data sensitif atau rahasia.":"Your messages are processed by AI services. Do not send sensitive or confidential data.",
      "Belum dimuat":"Not loaded yet",
      "1 unit untuk pesan biasa; 3 unit untuk permintaan multi-agent. Ini bukan estimasi biaya tagihan.":"1 unit per regular message; 3 units per multi-agent request. This is not a billing estimate.",
      "Guest Mode":"Guest Mode",
      "Keluar":"Sign out",
      "Memeriksa layanan…":"Checking service…",
      "YOUR AI WORKSPACE":"YOUR AI WORKSPACE",
      "Generator Draft Email":"Email draft generator",
      "Periksa dan kirim sendiri; email tidak dikirim otomatis.":"Review and send it yourself; emails are not sent automatically.",
      "Tujuan / konteks *":"Purpose / context *",
      "Informasi yang harus disampaikan":"Information to include",
      "Pilih mode AI":"Choose AI mode",
      "Multi-agent (disarankan)":"Multi-agent (recommended)",
      "Researcher · Riset":"Researcher · Research",
      "Analyst · Analisis":"Analyst · Analysis",
      "Writer · Penulisan":"Writer · Writing",
      "Fact Checker · Audit":"Fact Checker · Audit",
      "Strategist · Strategi":"Strategist · Strategy",
      "Coder · Coding":"Coder · Coding",
      "Planner · Perencanaan":"Planner · Planning",
      "Critic · Kritik":"Critic · Critique",
      "Summarizer · Ringkasan":"Summarizer · Summary",
      "Translator · Terjemahan":"Translator · Translation",
      "Text Analyst · Analisis Teks":"Text Analyst · Text analysis",
      "Kelola koneksi layanan eksternal BOR AI.":"Manage BOR AI external service connections.",
      "Repository, perubahan kode, commit, dan deployment":"Repositories, code changes, commits, and deployments",
      "Hubungkan GitHub untuk membaca repository dan mengelola perubahan dengan izinmu.":"Connect GitHub to read repositories and manage changes with your permission.",
      "Periksa koneksi akun":"Check account connection",
      "Repository yang dapat diakses melalui instalasi BOR AI.":"Repositories accessible through the BOR AI installation.",
      "Filter visibilitas":"Visibility filter",
      "Public":"Public",
      "Private":"Private",
      "Intelligence Without Limit":"Intelligence Without Limit",
      "Apa itu BOR AI?":"What is BOR AI?",
      "Yang bisa kamu lakukan":"What you can do",
      "Pilih mode riset, analisis, penulisan, coding, strategi, perencanaan, dan lainnya.":"Choose research, analysis, writing, coding, strategy, planning, and other modes.",
      "Kelola percakapan dengan pencarian, pin, arsip, rename, ekspor, dan kontrol generasi.":"Manage conversations with search, pinning, archive, rename, export, and generation controls.",
      "Untuk akun yang masuk, memori bersifat opsional dan hanya menyimpan hal yang kamu pilih.":"For signed-in accounts, memory is optional and only stores what you choose.",
      "Privasi dan kendali":"Privacy and control",
      "Percakapan Guest Mode hanya berada di memori halaman dan tidak menjadi riwayat akun.":"Guest Mode conversations exist only in page memory and do not become account history.",
      "Riwayat akun yang masuk bersifat privat dan dibatasi ke akun pemiliknya.":"Signed-in account history is private and restricted to its owner.",
      "Memori opsional nonaktif secara default dan memerlukan tindakan eksplisit.":"Optional memory is off by default and requires explicit action.",
      "Panel penggunaan menampilkan kuota akun atau sesi saat ini, bukan estimasi tagihan.":"The usage panel shows the current account or session quota, not a billing estimate.",
      "Gunakan penilaianmu sendiri.":"Use your own judgment.",
      "Repository resmi ↗":"Official repository ↗",
      "Simpan":"Save",
      "Aktifkan memori":"Enable memory",
      "Jangan simpan data sensitif":"Do not store sensitive data",
      "kamu sendiri":"you choose"

    }},
    id:{label:"Bahasa Indonesia",dir:"ltr",messages:{}},
    es:{label:"Español",dir:"ltr",messages:{
      "Navigation":"Navegación","Search conversations":"Buscar conversaciones","New chat":"Nuevo chat","Conversations":"Conversaciones","View archive":"Ver archivo","Usage":"Uso","Integrations":"Integraciones","Memory":"Memoria","About BOR AI":"Acerca de BOR AI","Delete all history":"Eliminar todo el historial","Think smarter. Do more.":"Piensa mejor. Haz más.","One AI workspace for research, analysis, writing, and building.":"Un espacio de IA para investigar, analizar, escribir y crear.","Strategic planning":"Planificación estratégica","In-depth analysis":"Análisis profundo","Idea development":"Desarrollo de ideas","Engineering & coding":"Ingeniería y programación","Message BOR AI…":"Mensaje para BOR AI…","Send message":"Enviar mensaje","Stop generating":"Detener generación","Service online":"Servicio activo","Connected to BOR AI":"Conectado a BOR AI","Was this answer helpful?":"¿Te resultó útil esta respuesta?","Copy":"Copiar","Regenerate":"Regenerar","Language":"Idioma","Usage today":"Uso de hoy","Service unavailable":"Servicio no disponible","Service not ready":"Servicio no preparado","Email":"Correo electrónico","Create email draft":"Crear borrador de correo","Send feedback":"Enviar comentarios","Connect GitHub account":"Conectar cuenta de GitHub","Disconnect":"Desconectar","Search repositories":"Buscar repositorios","Loading repositories…":"Cargando repositorios…","Continue with Google":"Continuar con Google","Continue as Guest":"Continuar como invitado"
    }},
    fr:{label:"Français",dir:"ltr",messages:{
      "Navigation":"Navigation","Search conversations":"Rechercher des conversations","New chat":"Nouvelle discussion","Conversations":"Conversations","View archive":"Voir les archives","Usage":"Utilisation","Integrations":"Intégrations","Memory":"Mémoire","About BOR AI":"À propos de BOR AI","Delete all history":"Supprimer tout l’historique","Think smarter. Do more.":"Réfléchissez mieux. Faites plus.","One AI workspace for research, analysis, writing, and building.":"Un espace IA pour rechercher, analyser, écrire et créer.","Strategic planning":"Planification stratégique","In-depth analysis":"Analyse approfondie","Idea development":"Développement d’idées","Engineering & coding":"Ingénierie et programmation","Message BOR AI…":"Message pour BOR AI…","Send message":"Envoyer","Stop generating":"Arrêter la génération","Service online":"Service actif","Connected to BOR AI":"Connecté à BOR AI","Was this answer helpful?":"Cette réponse vous a-t-elle aidé ?","Copy":"Copier","Regenerate":"Régénérer","Language":"Langue","Usage today":"Utilisation aujourd’hui","Service unavailable":"Service indisponible","Service not ready":"Service non prêt","Email":"E-mail","Create email draft":"Créer un brouillon d’e-mail","Send feedback":"Envoyer un avis","Connect GitHub account":"Connecter le compte GitHub","Disconnect":"Déconnecter","Search repositories":"Rechercher des dépôts","Loading repositories…":"Chargement des dépôts…","Continue with Google":"Continuer avec Google","Continue as Guest":"Continuer en tant qu’invité"
    }},
    de:{label:"Deutsch",dir:"ltr",messages:{
      "Navigation":"Navigation","Search conversations":"Unterhaltungen suchen","New chat":"Neuer Chat","Conversations":"Unterhaltungen","View archive":"Archiv ansehen","Usage":"Nutzung","Integrations":"Integrationen","Memory":"Erinnerungen","About BOR AI":"Über BOR AI","Delete all history":"Gesamten Verlauf löschen","Think smarter. Do more.":"Denke klüger. Erreiche mehr.","One AI workspace for research, analysis, writing, and building.":"Ein KI-Arbeitsbereich für Recherche, Analyse, Schreiben und Entwicklung.","Strategic planning":"Strategische Planung","In-depth analysis":"Tiefgehende Analyse","Idea development":"Ideenentwicklung","Engineering & coding":"Technik & Programmierung","Message BOR AI…":"Nachricht an BOR AI…","Send message":"Nachricht senden","Stop generating":"Generierung stoppen","Service online":"Dienst aktiv","Connected to BOR AI":"Mit BOR AI verbunden","Was this answer helpful?":"War diese Antwort hilfreich?","Copy":"Kopieren","Regenerate":"Erneut generieren","Language":"Sprache","Usage today":"Heutige Nutzung","Service unavailable":"Dienst nicht verfügbar","Service not ready":"Dienst nicht bereit","Email":"E-Mail","Create email draft":"E-Mail-Entwurf erstellen","Send feedback":"Feedback senden","Connect GitHub account":"GitHub-Konto verbinden","Disconnect":"Trennen","Search repositories":"Repositories suchen","Loading repositories…":"Repositories werden geladen…","Continue with Google":"Mit Google fortfahren","Continue as Guest":"Als Gast fortfahren"
    }},
    pt:{label:"Português (Brasil)",dir:"ltr",messages:{
      "Navigation":"Navegação","Search conversations":"Pesquisar conversas","New chat":"Novo chat","Conversations":"Conversas","View archive":"Ver arquivo","Usage":"Uso","Integrations":"Integrações","Memory":"Memória","About BOR AI":"Sobre o BOR AI","Delete all history":"Excluir todo o histórico","Think smarter. Do more.":"Pense melhor. Faça mais.","One AI workspace for research, analysis, writing, and building.":"Um espaço de IA para pesquisar, analisar, escrever e desenvolver.","Strategic planning":"Planejamento estratégico","In-depth analysis":"Análise aprofundada","Idea development":"Desenvolvimento de ideias","Engineering & coding":"Engenharia e programação","Message BOR AI…":"Mensagem para o BOR AI…","Send message":"Enviar mensagem","Stop generating":"Parar geração","Service online":"Serviço ativo","Connected to BOR AI":"Conectado ao BOR AI","Was this answer helpful?":"Esta resposta foi útil?","Copy":"Copiar","Regenerate":"Gerar novamente","Language":"Idioma","Usage today":"Uso de hoje","Service unavailable":"Serviço indisponível","Service not ready":"Serviço não está pronto","Email":"E-mail","Create email draft":"Criar rascunho de e-mail","Send feedback":"Enviar feedback","Connect GitHub account":"Conectar conta do GitHub","Disconnect":"Desconectar","Search repositories":"Pesquisar repositórios","Loading repositories…":"Carregando repositórios…","Continue with Google":"Continuar com o Google","Continue as Guest":"Continuar como visitante"
    }},
    ja:{label:"日本語",dir:"ltr",messages:{
      "Navigation":"ナビゲーション","Search conversations":"会話を検索","New chat":"新しいチャット","Conversations":"会話","View archive":"アーカイブを見る","Usage":"使用状況","Integrations":"連携","Memory":"メモリ","About BOR AI":"BOR AIについて","Delete all history":"履歴をすべて削除","Think smarter. Do more.":"より賢く考え、もっと実現する。","One AI workspace for research, analysis, writing, and building.":"調査、分析、執筆、開発のためのAIワークスペース。","Strategic planning":"戦略立案","In-depth analysis":"詳細分析","Idea development":"アイデア開発","Engineering & coding":"エンジニアリング・コーディング","Message BOR AI…":"BOR AIにメッセージ…","Send message":"送信","Stop generating":"生成を停止","Service online":"サービス稼働中","Connected to BOR AI":"BOR AIに接続済み","Was this answer helpful?":"この回答は役に立ちましたか？","Copy":"コピー","Regenerate":"再生成","Language":"言語","Usage today":"本日の使用量","Service unavailable":"サービスを利用できません","Service not ready":"サービスの準備ができていません","Email":"メール","Create email draft":"メールの下書きを作成","Send feedback":"フィードバックを送信","Connect GitHub account":"GitHubアカウントを接続","Disconnect":"接続を解除","Search repositories":"リポジトリを検索","Loading repositories…":"リポジトリを読み込み中…","Continue with Google":"Googleで続行","Continue as Guest":"ゲストとして続行"
    }},
    ko:{label:"한국어",dir:"ltr",messages:{
      "Navigation":"탐색","Search conversations":"대화 검색","New chat":"새 채팅","Conversations":"대화","View archive":"보관함 보기","Usage":"사용량","Integrations":"연동","Memory":"메모리","About BOR AI":"BOR AI 소개","Delete all history":"전체 기록 삭제","Think smarter. Do more.":"더 깊이 생각하고, 더 많이 실현하세요.","One AI workspace for research, analysis, writing, and building.":"조사, 분석, 글쓰기, 개발을 위한 통합 AI 작업 공간.","Strategic planning":"전략 기획","In-depth analysis":"심층 분석","Idea development":"아이디어 개발","Engineering & coding":"엔지니어링 및 코딩","Message BOR AI…":"BOR AI에 메시지…","Send message":"메시지 보내기","Stop generating":"생성 중지","Service online":"서비스 정상 작동","Connected to BOR AI":"BOR AI에 연결됨","Was this answer helpful?":"이 답변이 도움이 되었나요?","Copy":"복사","Regenerate":"다시 생성","Language":"언어","Usage today":"오늘 사용량","Service unavailable":"서비스를 사용할 수 없습니다","Service not ready":"서비스 준비가 완료되지 않았습니다","Email":"이메일","Create email draft":"이메일 초안 작성","Send feedback":"피드백 보내기","Connect GitHub account":"GitHub 계정 연결","Disconnect":"연결 해제","Search repositories":"저장소 검색","Loading repositories…":"저장소 불러오는 중…","Continue with Google":"Google로 계속하기","Continue as Guest":"게스트로 계속하기"
    }},
    zh:{label:"简体中文",dir:"ltr",messages:{
      "Navigation":"导航","Search conversations":"搜索对话","New chat":"新建聊天","Conversations":"对话","View archive":"查看归档","Usage":"用量","Integrations":"集成","Memory":"记忆","About BOR AI":"关于 BOR AI","Delete all history":"删除所有历史记录","Think smarter. Do more.":"思考更聪明，成就更多。","One AI workspace for research, analysis, writing, and building.":"集研究、分析、写作与开发于一体的 AI 工作空间。","Strategic planning":"战略规划","In-depth analysis":"深度分析","Idea development":"创意开发","Engineering & coding":"工程与编程","Message BOR AI…":"给 BOR AI 发送消息…","Send message":"发送消息","Stop generating":"停止生成","Service online":"服务正常","Connected to BOR AI":"已连接 BOR AI","Was this answer helpful?":"这个回答有帮助吗？","Copy":"复制","Regenerate":"重新生成","Language":"语言","Usage today":"今日用量","Service unavailable":"服务不可用","Service not ready":"服务尚未就绪","Email":"电子邮件","Create email draft":"创建邮件草稿","Send feedback":"发送反馈","Connect GitHub account":"连接 GitHub 账户","Disconnect":"断开连接","Search repositories":"搜索代码仓库","Loading repositories…":"正在加载代码仓库…","Continue with Google":"使用 Google 继续","Continue as Guest":"以访客身份继续"
    }},
    ar:{label:"العربية",dir:"rtl",messages:{
      "Navigation":"التنقل","Search conversations":"البحث في المحادثات","New chat":"محادثة جديدة","Conversations":"المحادثات","View archive":"عرض الأرشيف","Usage":"الاستخدام","Integrations":"التكاملات","Memory":"الذاكرة","About BOR AI":"حول BOR AI","Delete all history":"حذف كل السجل","Think smarter. Do more.":"فكّر بذكاء أكبر. أنجز المزيد.","One AI workspace for research, analysis, writing, and building.":"مساحة عمل واحدة للبحث والتحليل والكتابة والتطوير.","Strategic planning":"التخطيط الاستراتيجي","In-depth analysis":"تحليل متعمق","Idea development":"تطوير الأفكار","Engineering & coding":"الهندسة والبرمجة","Message BOR AI…":"اكتب رسالة إلى BOR AI…","Send message":"إرسال الرسالة","Stop generating":"إيقاف الإنشاء","Service online":"الخدمة تعمل","Connected to BOR AI":"متصل بـ BOR AI","Was this answer helpful?":"هل كانت هذه الإجابة مفيدة؟","Copy":"نسخ","Regenerate":"إعادة الإنشاء","Language":"اللغة","Usage today":"الاستخدام اليوم","Service unavailable":"الخدمة غير متاحة","Service not ready":"الخدمة غير جاهزة","Email":"البريد الإلكتروني","Create email draft":"إنشاء مسودة بريد إلكتروني","Send feedback":"إرسال الملاحظات","Connect GitHub account":"ربط حساب GitHub","Disconnect":"قطع الاتصال","Search repositories":"البحث في المستودعات","Loading repositories…":"جارٍ تحميل المستودعات…","Continue with Google":"المتابعة باستخدام Google","Continue as Guest":"المتابعة كضيف"
    }}
  };
  // Workspace copy shares the existing locale pipeline.
  Object.assign(locales.en.messages,{"Apa yang ingin kamu kerjakan?": "What can I help you with?", "Mulai dari ide, lanjutkan jadi langkah nyata.": "Start with an idea. Make it happen.", "Tulis pesan untuk BOR AI…": "Message BOR AI…", "Menulis": "Writing", "Analisis": "Analysis", "Rencana": "Planning", "Pengaturan": "Settings", "Tampilan": "Appearance", "Terang": "Light", "Gelap": "Dark", "Ikuti perangkat": "Use device setting", "Tema tampilan": "Appearance theme", "Alat": "Tools", "Lampiran": "Attachments", "Tambahkan lampiran": "Add attachment", "Paket akun": "Account plan", "Susun langkah selanjutnya": "Plan your next steps", "Pahami masalah lebih dalam": "Understand the problem", "Kembangkan ide dan tulisan": "Develop ideas and writing", "Tinjau dan perbaiki kode": "Review and improve code"});
  Object.assign(locales.id.messages,{"What can I help you with?": "Apa yang ingin kamu kerjakan?", "Start with an idea. Make it happen.": "Mulai dari ide, lanjutkan jadi langkah nyata.", "Message BOR AI…": "Tulis pesan untuk BOR AI…", "Writing": "Menulis", "Analysis": "Analisis", "Planning": "Rencana", "Settings": "Pengaturan", "Appearance": "Tampilan", "Light": "Terang", "Dark": "Gelap", "Use device setting": "Ikuti perangkat", "Appearance theme": "Tema tampilan", "Tools": "Alat", "Attachments": "Lampiran", "Add attachment": "Tambahkan lampiran", "Account plan": "Paket akun", "Plan your next steps": "Susun langkah selanjutnya", "Understand the problem": "Pahami masalah lebih dalam", "Develop ideas and writing": "Kembangkan ide dan tulisan", "Review and improve code": "Tinjau dan perbaiki kode"});
  Object.assign(locales.es.messages,{"What can I help you with?": "¿En qué te gustaría trabajar?", "Start with an idea. Make it happen.": "Empieza con una idea. Hazla realidad.", "Message BOR AI…": "Escribe a BOR AI…", "Writing": "Escritura", "Analysis": "Análisis", "Planning": "Planificación", "Settings": "Ajustes", "Appearance": "Apariencia", "Light": "Claro", "Dark": "Oscuro", "Use device setting": "Usar ajuste del dispositivo", "Tools": "Herramientas", "Attachments": "Adjuntos", "Add attachment": "Añadir archivo", "Account plan": "Plan de cuenta"});
  Object.assign(locales.fr.messages,{"What can I help you with?": "Sur quoi souhaitez-vous travailler ?", "Start with an idea. Make it happen.": "Une idée, puis des actions concrètes.", "Message BOR AI…": "Écrivez à BOR AI…", "Writing": "Rédaction", "Analysis": "Analyse", "Planning": "Planification", "Settings": "Paramètres", "Appearance": "Apparence", "Light": "Clair", "Dark": "Sombre", "Use device setting": "Suivre l’appareil", "Tools": "Outils", "Attachments": "Pièces jointes", "Add attachment": "Ajouter un fichier", "Account plan": "Offre du compte"});
  Object.assign(locales.de.messages,{"What can I help you with?": "Woran möchtest du arbeiten?", "Start with an idea. Make it happen.": "Von der Idee zum nächsten Schritt.", "Message BOR AI…": "Nachricht an BOR AI…", "Writing": "Schreiben", "Analysis": "Analyse", "Planning": "Planung", "Settings": "Einstellungen", "Appearance": "Darstellung", "Light": "Hell", "Dark": "Dunkel", "Use device setting": "Geräteeinstellung", "Tools": "Werkzeuge", "Attachments": "Anhänge", "Add attachment": "Anhang hinzufügen", "Account plan": "Kontotarif"});
  Object.assign(locales.pt.messages,{"What can I help you with?": "No que você quer trabalhar?", "Start with an idea. Make it happen.": "Comece com uma ideia. Faça acontecer.", "Message BOR AI…": "Mensagem para BOR AI…", "Writing": "Escrita", "Analysis": "Análise", "Planning": "Planejamento", "Settings": "Configurações", "Appearance": "Aparência", "Light": "Claro", "Dark": "Escuro", "Use device setting": "Seguir dispositivo", "Tools": "Ferramentas", "Attachments": "Anexos", "Add attachment": "Adicionar anexo", "Account plan": "Plano da conta"});
  Object.assign(locales.ja.messages,{"What can I help you with?": "何に取り組みますか？", "Start with an idea. Make it happen.": "アイデアを、具体的な一歩へ。", "Message BOR AI…": "BOR AI にメッセージ…", "Writing": "文章作成", "Analysis": "分析", "Planning": "計画", "Settings": "設定", "Appearance": "外観", "Light": "ライト", "Dark": "ダーク", "Use device setting": "端末の設定に従う", "Tools": "ツール", "Attachments": "添付ファイル", "Add attachment": "ファイルを追加", "Account plan": "アカウントプラン"});
  Object.assign(locales.ko.messages,{"What can I help you with?": "어떤 작업을 시작할까요?", "Start with an idea. Make it happen.": "아이디어를 구체적인 행동으로.", "Message BOR AI…": "BOR AI에 메시지 보내기…", "Writing": "글쓰기", "Analysis": "분석", "Planning": "계획", "Settings": "설정", "Appearance": "화면 설정", "Light": "밝게", "Dark": "어둡게", "Use device setting": "기기 설정 사용", "Tools": "도구", "Attachments": "첨부 파일", "Add attachment": "파일 추가", "Account plan": "계정 요금제"});
  Object.assign(locales.zh.messages,{"What can I help you with?": "你想做些什么？", "Start with an idea. Make it happen.": "从想法开始，让行动发生。", "Message BOR AI…": "给 BOR AI 发送消息…", "Writing": "写作", "Analysis": "分析", "Planning": "规划", "Settings": "设置", "Appearance": "外观", "Light": "浅色", "Dark": "深色", "Use device setting": "跟随设备", "Tools": "工具", "Attachments": "附件", "Add attachment": "添加附件", "Account plan": "账户套餐"});
  Object.assign(locales.ar.messages,{"What can I help you with?": "ما الذي ترغب في العمل عليه؟", "Start with an idea. Make it happen.": "ابدأ بفكرة، وحوّلها إلى خطوات عملية.", "Message BOR AI…": "اكتب رسالة إلى BOR AI…", "Writing": "الكتابة", "Analysis": "التحليل", "Planning": "التخطيط", "Settings": "الإعدادات", "Appearance": "المظهر", "Light": "فاتح", "Dark": "داكن", "Use device setting": "اتباع الجهاز", "Tools": "الأدوات", "Attachments": "المرفقات", "Add attachment": "إضافة مرفق", "Account plan": "خطة الحساب"});
  const idToEnglish = Object.fromEntries(Object.entries(locales.en.messages).map(([id,en])=>[id,en]));
  const aliases = {
    "Ruang kerja AI terpadu untuk riset, analisis, penulisan, dan pengembangan.":"One AI workspace for research, analysis, writing, and building.",
    "Susun prioritas dan langkah eksekusi":"Set priorities and define execution steps",
    "Evaluasi opsi, risiko, dan trade-off":"Evaluate options, risks, and trade-offs",
    "Ubah gagasan menjadi konsep konkret":"Turn ideas into concrete concepts",
    "Review, debugging, dan solusi teknis":"Reviews, debugging, and technical solutions"
  };
  // Dynamic workspace strings are keyed by their Indonesian source text so
  // runtime-created buttons, status labels, toasts, and empty states use the same locale layer.
  const extraTranslations = {
    en: {
      "Ekspor chat":"Export chat","Cetak PDF":"Print PDF","Nada":"Tone","Bahasa Indonesia":"Indonesian","Bahasa Indonesia dan English":"Indonesian and English",
      "Siapkan draft di chat":"Prepare draft in chat","Edit & kirim":"Edit & send","Buat ulang":"Regenerate","Teks":"Text","PDF / Cetak":"PDF / Print",
      "Kirim feedback":"Send feedback","Feedback tersimpan":"Feedback saved","Perbarui feedback":"Update feedback","Jawaban tidak membantu":"This answer was not helpful","Tidak membantu":"Not helpful",
      "Layanan aktif":"Service online","Terhubung ke BOR AI":"Connected to BOR AI","Layanan tidak aktif":"Service unavailable","Status tidak siap":"Service not ready",
      "Memeriksa koneksi…":"Checking connection…","Belum terhubung":"Not connected","Hubungkan akun GitHub":"Connect GitHub account","Putuskan koneksi":"Disconnect",
      "Akun GitHub siap digunakan. Akses repository tetap mengikuti izin GitHub App yang kamu berikan.":"GitHub account is ready. Repository access follows the permissions you granted to the GitHub App.",
      "Hubungkan akun GitHub untuk membaca repository dan mengelola perubahan setelah mendapat izinmu.":"Connect GitHub to read repositories and manage changes after you grant permission.",
      "Tidak ada repository yang cocok dengan pencarian.":"No repositories match your search.","Belum ada repository yang tersedia.":"No repositories are available yet.",
      "Pilih repository untuk melihat detailnya.":"Select a repository to view its details.","Tidak ada deskripsi.":"No description.",
      "Memuat daftar repository…":"Loading repositories…","Coba muat ulang. Jika masih gagal, periksa izin instalasi GitHub App.":"Try reloading. If the problem persists, check the GitHub App installation permissions.",
      "Masuk sebagai":"Signed in as","Keluar":"Sign out","Chat guest hanya ada di halaman ini dan hilang saat dimuat ulang. Masuk dengan Google untuk menyimpan riwayat permanen.":"Guest chats exist only on this page and disappear after reload. Sign in with Google to save history permanently.",
      "Memuat penggunaan…":"Loading usage…","Penggunaan belum dapat ditampilkan.":"Usage cannot be displayed.","Arsip":"Archive","Riwayat akun":"Account history","Sesi ini · Guest Mode":"This session · Guest Mode",
      "Lihat riwayat":"View history","Lihat arsip":"View archive","Percakapan baru":"New conversation","Lepas sematan":"Unpin","Sematkan":"Pin","Pulihkan dari arsip":"Restore from archive","Arsipkan":"Archive","Ubah judul":"Rename",
      "Tidak ada percakapan yang cocok.":"No conversations match.","Belum ada percakapan yang diarsipkan.":"No archived conversations yet.","Belum ada percakapan.":"No conversations yet.","Muat lebih banyak":"Load more",
      "Pilih file PDF (.pdf).":"Choose a PDF file (.pdf).","Ukuran PDF maksimal 8 MB.":"Maximum PDF size is 8 MB.","File PDF tidak valid.":"The PDF file is invalid.","Membaca…":"Reading…","Memproses PDF…":"Processing PDF…",
      "Pilih file CSV, Excel (.xlsx), atau PowerPoint (.pptx).":"Choose a CSV, Excel (.xlsx), or PowerPoint (.pptx) file.","Ukuran file maksimal 5 MB.":"Maximum file size is 5 MB.","File kosong.":"The file is empty.",
      "PDF berhasil dibaca secara lokal. Tanyakan isinya di kolom chat.":"PDF was read locally. Ask about its contents in the chat.","OCR lokal selesai. Teks PDF siap dianalisis.":"Local OCR completed. PDF text is ready for analysis.",
      "Excel berhasil dibaca secara lokal. Tanyakan analisisnya di kolom chat.":"Excel was read locally. Ask for an analysis in the chat.","CSV berhasil dibaca secara lokal. Tanyakan analisisnya di kolom chat.":"CSV was read locally. Ask for an analysis in the chat.","PowerPoint berhasil dibaca secara lokal. Tanyakan isi slide di kolom chat.":"PowerPoint was read locally. Ask about the slides in the chat.",
      "Pesan tidak boleh kosong.":"The message cannot be empty.","Judul tidak boleh kosong.":"The title cannot be empty.","Judul chat diperbarui.":"Chat title updated.","Chat dihapus":"Chat deleted","Semua riwayat dihapus":"All history deleted",
      "Koneksi GitHub diputuskan.":"GitHub disconnected.","Berhasil masuk dengan Google":"Signed in with Google","Login Google gagal":"Google sign-in failed","Gagal keluar dari akun":"Failed to sign out.",
      "Generator email tidak tersedia.":"Email generator is unavailable.","Instruksi draft email siap. Periksa lalu tekan tombol kirim.":"Email draft instructions are ready. Review them, then press Send."
    },
    es: {
      "Ekspor chat":"Exportar chat","Cetak PDF":"Imprimir PDF","Nada":"Tono","Bahasa Indonesia":"Indonesio","Bahasa Indonesia dan English":"Indonesio e inglés","Siapkan draft di chat":"Preparar borrador en el chat","Edit & kirim":"Editar y enviar","Buat ulang":"Regenerar","Teks":"Texto","PDF / Cetak":"PDF / Imprimir","Kirim feedback":"Enviar comentarios","Feedback tersimpan":"Comentarios guardados","Perbarui feedback":"Actualizar comentarios","Jawaban tidak membantu":"Esta respuesta no fue útil","Tidak membantu":"No útil","Memeriksa koneksi…":"Comprobando la conexión…","Belum terhubung":"No conectado","Arsip":"Archivo","Riwayat akun":"Historial de la cuenta","Sesi ini · Guest Mode":"Esta sesión · Modo invitado","Lihat riwayat":"Ver historial","Lihat arsip":"Ver archivo","Percakapan baru":"Nueva conversación","Lepas sematan":"Desfijar","Sematkan":"Fijar","Pulihkan dari arsip":"Restaurar del archivo","Arsipkan":"Archivar","Ubah judul":"Cambiar título","Tidak ada percakapan yang cocok.":"No hay conversaciones que coincidan.","Belum ada percakapan.":"Aún no hay conversaciones.","Muat lebih banyak":"Cargar más","Membaca…":"Leyendo…","Memproses PDF…":"Procesando PDF…","File kosong.":"El archivo está vacío.","Pesan tidak boleh kosong.":"El mensaje no puede estar vacío.","Judul tidak boleh kosong.":"El título no puede estar vacío.","Judul chat diperbarui.":"Título del chat actualizado.","Chat dihapus":"Chat eliminado","Semua riwayat dihapus":"Todo el historial eliminado"
    },
    fr: {
      "Ekspor chat":"Exporter la conversation","Cetak PDF":"Imprimer en PDF","Nada":"Ton","Bahasa Indonesia":"Indonésien","Bahasa Indonesia dan English":"Indonésien et anglais","Siapkan draft di chat":"Préparer le brouillon dans le chat","Edit & kirim":"Modifier et envoyer","Buat ulang":"Régénérer","Teks":"Texte","PDF / Cetak":"PDF / Imprimer","Kirim feedback":"Envoyer un avis","Feedback tersimpan":"Avis enregistré","Perbarui feedback":"Mettre à jour l’avis","Jawaban tidak membantu":"Cette réponse n’a pas aidé","Tidak membantu":"Pas utile","Memeriksa koneksi…":"Vérification de la connexion…","Belum terhubung":"Non connecté","Arsip":"Archives","Riwayat akun":"Historique du compte","Sesi ini · Guest Mode":"Cette session · Mode invité","Lihat riwayat":"Voir l’historique","Lihat arsip":"Voir les archives","Percakapan baru":"Nouvelle conversation","Lepas sematan":"Désépingler","Sematkan":"Épingler","Pulihkan dari arsip":"Restaurer des archives","Arsipkan":"Archiver","Ubah judul":"Renommer","Tidak ada percakapan yang cocok.":"Aucune conversation correspondante.","Belum ada percakapan.":"Aucune conversation pour le moment.","Muat lebih banyak":"Charger plus","Membaca…":"Lecture…","Memproses PDF…":"Traitement du PDF…","File kosong.":"Le fichier est vide.","Pesan tidak boleh kosong.":"Le message ne peut pas être vide.","Judul tidak boleh kosong.":"Le titre ne peut pas être vide.","Judul chat diperbarui.":"Titre de la conversation mis à jour.","Chat dihapus":"Conversation supprimée","Semua riwayat dihapus":"Tout l’historique a été supprimé"
    },
    de: {
      "Ekspor chat":"Chat exportieren","Cetak PDF":"PDF drucken","Nada":"Ton","Bahasa Indonesia":"Indonesisch","Bahasa Indonesia dan English":"Indonesisch und Englisch","Siapkan draft di chat":"Entwurf im Chat vorbereiten","Edit & kirim":"Bearbeiten & senden","Buat ulang":"Erneut generieren","Teks":"Text","PDF / Cetak":"PDF / Drucken","Kirim feedback":"Feedback senden","Feedback tersimpan":"Feedback gespeichert","Perbarui feedback":"Feedback aktualisieren","Jawaban tidak membantu":"Diese Antwort war nicht hilfreich","Tidak membantu":"Nicht hilfreich","Memeriksa koneksi…":"Verbindung wird geprüft…","Belum terhubung":"Nicht verbunden","Arsip":"Archiv","Riwayat akun":"Kontoverlauf","Sesi ini · Guest Mode":"Diese Sitzung · Gastmodus","Lihat riwayat":"Verlauf anzeigen","Lihat arsip":"Archiv anzeigen","Percakapan baru":"Neues Gespräch","Lepas sematan":"Pin lösen","Sematkan":"Anheften","Pulihkan dari arsip":"Aus Archiv wiederherstellen","Arsipkan":"Archivieren","Ubah judul":"Umbenennen","Tidak ada percakapan yang cocok.":"Keine passenden Gespräche gefunden.","Belum ada percakapan.":"Noch keine Gespräche vorhanden.","Muat lebih banyak":"Mehr laden","Membaca…":"Wird gelesen…","Memproses PDF…":"PDF wird verarbeitet…","File kosong.":"Die Datei ist leer.","Pesan tidak boleh kosong.":"Die Nachricht darf nicht leer sein.","Judul tidak boleh kosong.":"Der Titel darf nicht leer sein.","Judul chat diperbarui.":"Chat-Titel aktualisiert.","Chat dihapus":"Chat gelöscht","Semua riwayat dihapus":"Gesamten Verlauf gelöscht"
    },
    pt: {
      "Ekspor chat":"Exportar conversa","Cetak PDF":"Imprimir PDF","Nada":"Tom","Bahasa Indonesia":"Indonésio","Bahasa Indonesia dan English":"Indonésio e inglês","Siapkan draft di chat":"Preparar rascunho no chat","Edit & kirim":"Editar e enviar","Buat ulang":"Gerar novamente","Teks":"Texto","PDF / Cetak":"PDF / Imprimir","Kirim feedback":"Enviar feedback","Feedback tersimpan":"Feedback salvo","Perbarui feedback":"Atualizar feedback","Jawaban tidak membantu":"Esta resposta não foi útil","Tidak membantu":"Não foi útil","Memeriksa koneksi…":"Verificando conexão…","Belum terhubung":"Não conectado","Arsip":"Arquivo","Riwayat akun":"Histórico da conta","Sesi ini · Guest Mode":"Esta sessão · Modo visitante","Lihat riwayat":"Ver histórico","Lihat arsip":"Ver arquivo","Percakapan baru":"Nova conversa","Lepas sematan":"Desafixar","Sematkan":"Fixar","Pulihkan dari arsip":"Restaurar do arquivo","Arsipkan":"Arquivar","Ubah judul":"Renomear","Tidak ada percakapan yang cocok.":"Nenhuma conversa correspondente.","Belum ada percakapan.":"Ainda não há conversas.","Muat lebih banyak":"Carregar mais","Membaca…":"Lendo…","Memproses PDF…":"Processando PDF…","File kosong.":"O arquivo está vazio.","Pesan tidak boleh kosong.":"A mensagem não pode ficar vazia.","Judul tidak boleh kosong.":"O título não pode ficar vazio.","Judul chat diperbarui.":"Título da conversa atualizado.","Chat dihapus":"Conversa excluída","Semua riwayat dihapus":"Todo o histórico foi excluído"
    },
    ja: {
      "Ekspor chat":"チャットをエクスポート","Cetak PDF":"PDFを印刷","Nada":"トーン","Bahasa Indonesia":"インドネシア語","Bahasa Indonesia dan English":"インドネシア語と英語","Siapkan draft di chat":"チャットで下書きを準備","Edit & kirim":"編集して送信","Buat ulang":"再生成","Teks":"テキスト","PDF / Cetak":"PDF / 印刷","Kirim feedback":"フィードバックを送信","Feedback tersimpan":"フィードバックを保存しました","Perbarui feedback":"フィードバックを更新","Jawaban tidak membantu":"この回答は役に立ちませんでした","Tidak membantu":"役に立たない","Memeriksa koneksi…":"接続を確認中…","Belum terhubung":"未接続","Arsip":"アーカイブ","Riwayat akun":"アカウント履歴","Sesi ini · Guest Mode":"このセッション · ゲストモード","Lihat riwayat":"履歴を見る","Lihat arsip":"アーカイブを見る","Percakapan baru":"新しい会話","Lepas sematan":"ピン留めを解除","Sematkan":"ピン留め","Pulihkan dari arsip":"アーカイブから復元","Arsipkan":"アーカイブ","Ubah judul":"タイトルを変更","Tidak ada percakapan yang cocok.":"一致する会話はありません。","Belum ada percakapan.":"会話はまだありません。","Muat lebih banyak":"さらに読み込む","Membaca…":"読み込み中…","Memproses PDF…":"PDFを処理中…","File kosong.":"ファイルが空です。","Pesan tidak boleh kosong.":"メッセージを入力してください。","Judul tidak boleh kosong.":"タイトルを入力してください。","Judul chat diperbarui.":"チャットのタイトルを更新しました。","Chat dihapus":"チャットを削除しました","Semua riwayat dihapus":"すべての履歴を削除しました"
    },
    ko: {
      "Ekspor chat":"채팅 내보내기","Cetak PDF":"PDF 인쇄","Nada":"어조","Bahasa Indonesia":"인도네시아어","Bahasa Indonesia dan English":"인도네시아어 및 영어","Siapkan draft di chat":"채팅에서 초안 준비","Edit & kirim":"수정 후 보내기","Buat ulang":"다시 생성","Teks":"텍스트","PDF / Cetak":"PDF / 인쇄","Kirim feedback":"피드백 보내기","Feedback tersimpan":"피드백이 저장되었습니다","Perbarui feedback":"피드백 업데이트","Jawaban tidak membantu":"이 답변은 도움이 되지 않았습니다","Tidak membantu":"도움이 되지 않음","Memeriksa koneksi…":"연결 확인 중…","Belum terhubung":"연결되지 않음","Arsip":"보관함","Riwayat akun":"계정 기록","Sesi ini · Guest Mode":"이 세션 · 게스트 모드","Lihat riwayat":"기록 보기","Lihat arsip":"보관함 보기","Percakapan baru":"새 대화","Lepas sematan":"고정 해제","Sematkan":"고정","Pulihkan dari arsip":"보관함에서 복원","Arsipkan":"보관","Ubah judul":"제목 변경","Tidak ada percakapan yang cocok.":"일치하는 대화가 없습니다.","Belum ada percakapan.":"아직 대화가 없습니다.","Muat lebih banyak":"더 불러오기","Membaca…":"읽는 중…","Memproses PDF…":"PDF 처리 중…","File kosong.":"파일이 비어 있습니다.","Pesan tidak boleh kosong.":"메시지를 입력해 주세요.","Judul tidak boleh kosong.":"제목을 입력해 주세요.","Judul chat diperbarui.":"채팅 제목이 업데이트되었습니다.","Chat dihapus":"채팅이 삭제되었습니다","Semua riwayat dihapus":"모든 기록이 삭제되었습니다"
    },
    zh: {
      "Ekspor chat":"导出聊天","Cetak PDF":"打印 PDF","Nada":"语气","Bahasa Indonesia":"印度尼西亚语","Bahasa Indonesia dan English":"印度尼西亚语和英语","Siapkan draft di chat":"在聊天中准备草稿","Edit & kirim":"编辑并发送","Buat ulang":"重新生成","Teks":"文本","PDF / Cetak":"PDF / 打印","Kirim feedback":"发送反馈","Feedback tersimpan":"反馈已保存","Perbarui feedback":"更新反馈","Jawaban tidak membantu":"此回答没有帮助","Tidak membantu":"没有帮助","Memeriksa koneksi…":"正在检查连接…","Belum terhubung":"未连接","Arsip":"归档","Riwayat akun":"账户历史记录","Sesi ini · Guest Mode":"此会话 · 访客模式","Lihat riwayat":"查看历史记录","Lihat arsip":"查看归档","Percakapan baru":"新对话","Lepas sematan":"取消置顶","Sematkan":"置顶","Pulihkan dari arsip":"从归档中恢复","Arsipkan":"归档","Ubah judul":"重命名","Tidak ada percakapan yang cocok.":"没有匹配的对话。","Belum ada percakapan.":"暂无对话。","Muat lebih banyak":"加载更多","Membaca…":"正在读取…","Memproses PDF…":"正在处理 PDF…","File kosong.":"文件为空。","Pesan tidak boleh kosong.":"消息不能为空。","Judul tidak boleh kosong.":"标题不能为空。","Judul chat diperbarui.":"聊天标题已更新。","Chat dihapus":"聊天已删除","Semua riwayat dihapus":"所有历史记录已删除"
    },
    ar: {
      "Ekspor chat":"تصدير المحادثة","Cetak PDF":"طباعة PDF","Nada":"النبرة","Bahasa Indonesia":"الإندونيسية","Bahasa Indonesia dan English":"الإندونيسية والإنجليزية","Siapkan draft di chat":"إعداد المسودة في المحادثة","Edit & kirim":"تعديل وإرسال","Buat ulang":"إعادة الإنشاء","Teks":"نص","PDF / Cetak":"PDF / طباعة","Kirim feedback":"إرسال الملاحظات","Feedback tersimpan":"تم حفظ الملاحظات","Perbarui feedback":"تحديث الملاحظات","Jawaban tidak membantu":"هذه الإجابة لم تكن مفيدة","Tidak membantu":"غير مفيد","Memeriksa koneksi…":"جارٍ التحقق من الاتصال…","Belum terhubung":"غير متصل","Arsip":"الأرشيف","Riwayat akun":"سجل الحساب","Sesi ini · Guest Mode":"هذه الجلسة · وضع الضيف","Lihat riwayat":"عرض السجل","Lihat arsip":"عرض الأرشيف","Percakapan baru":"محادثة جديدة","Lepas sematan":"إلغاء التثبيت","Sematkan":"تثبيت","Pulihkan dari arsip":"استعادة من الأرشيف","Arsipkan":"أرشفة","Ubah judul":"تغيير العنوان","Tidak ada percakapan yang cocok.":"لا توجد محادثات مطابقة.","Belum ada percakapan.":"لا توجد محادثات بعد.","Muat lebih banyak":"تحميل المزيد","Membaca…":"جارٍ القراءة…","Memproses PDF…":"جارٍ معالجة PDF…","File kosong.":"الملف فارغ.","Pesan tidak boleh kosong.":"لا يمكن أن تكون الرسالة فارغة.","Judul tidak boleh kosong.":"لا يمكن أن يكون العنوان فارغًا.","Judul chat diperbarui.":"تم تحديث عنوان المحادثة.","Chat dihapus":"تم حذف المحادثة","Semua riwayat dihapus":"تم حذف السجل بالكامل"
    }
  };

  /* Expanded core UI translations for all supported locales. */
  Object.assign(locales.es.messages, {"Today's usage":"Uso de hoy","Set priorities and define execution steps":"Define prioridades y pasos de ejecución","Evaluate options, risks, and trade-offs":"Evalúa opciones, riesgos y compensaciones","Turn ideas into concrete concepts":"Convierte ideas en conceptos concretos","Reviews, debugging, and technical solutions":"Revisiones, depuración y soluciones técnicas","Enter = new line · press ↑ to send":"Enter = nueva línea · pulsa ↑ para enviar","Prepare draft in chat":"Preparar borrador en el chat","Email draft generator":"Generador de borradores de correo","Recipient (optional)":"Destinatario (opcional)","Subject (optional)":"Asunto (opcional)","Purpose / context *":"Objetivo / contexto *","Key points (optional)":"Puntos clave (opcional)","Professional":"Profesional","Formal":"Formal","Friendly":"Cercano","Persuasive":"Persuasivo","Brief and direct":"Breve y directo","View multi-agent process":"Ver proceso multiagente","Edit & send":"Editar y enviar","Close integrations":"Cerrar integraciones","Select a repository to view its details.":"Selecciona un repositorio para ver sus detalles.","Nothing saved yet.":"Aún no hay nada guardado.","Delete all memories":"Eliminar todos los recuerdos","Saved":"Guardado","Google account":"Cuenta de Google","AI can make mistakes. Verify important information before making decisions.":"La IA puede cometer errores. Verifica la información importante antes de tomar decisiones.","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"Investiga, analiza, desarrolla ideas, programa y planifica con un asistente de IA multiagente.","Sign out":"Cerrar sesión","Checking service…":"Comprobando el servicio…","Review and send it yourself; emails are not sent automatically.":"Revísalo y envíalo tú mismo; los correos no se envían automáticamente.","Information to include":"Información que se debe incluir","Choose AI mode":"Elegir modo de IA","Multi-agent (recommended)":"Multiagente (recomendado)","Researcher · Research":"Investigador · Investigación","Analyst · Analysis":"Analista · Análisis","Writer · Writing":"Redactor · Escritura","Fact Checker · Audit":"Verificador · Auditoría","Strategist · Strategy":"Estratega · Estrategia","Coder · Coding":"Programador · Código","Planner · Planning":"Planificador · Planificación","Critic · Critique":"Crítico · Evaluación","Summarizer · Summary":"Resumidor · Resumen","Translator · Translation":"Traductor · Traducción","Text Analyst · Text analysis":"Analista de texto · Análisis de texto","Manage BOR AI external service connections.":"Gestiona las conexiones de servicios externos de BOR AI.","Repositories, code changes, commits, and deployments":"Repositorios, cambios de código, commits y despliegues","Check account connection":"Comprobar conexión de la cuenta","Repositories accessible through the BOR AI installation.":"Repositorios accesibles mediante la instalación de BOR AI.","Visibility filter":"Filtro de visibilidad","What is BOR AI?":"¿Qué es BOR AI?","What you can do":"Qué puedes hacer","Privacy and control":"Privacidad y control","Use your own judgment.":"Usa tu propio criterio.","Official repository ↗":"Repositorio oficial ↗","Enable memory":"Activar memoria","Do not store sensitive data":"No guardes datos sensibles"});
  Object.assign(locales.fr.messages, {"Today's usage":"Utilisation aujourd’hui","Set priorities and define execution steps":"Définir les priorités et les étapes d’exécution","Evaluate options, risks, and trade-offs":"Évaluer les options, les risques et les compromis","Turn ideas into concrete concepts":"Transformer les idées en concepts concrets","Reviews, debugging, and technical solutions":"Révisions, débogage et solutions techniques","Enter = new line · press ↑ to send":"Entrée = nouvelle ligne · appuyez sur ↑ pour envoyer","Prepare draft in chat":"Préparer le brouillon dans la discussion","Email draft generator":"Générateur de brouillons d’e-mail","Recipient (optional)":"Destinataire (facultatif)","Subject (optional)":"Objet (facultatif)","Purpose / context *":"Objectif / contexte *","Key points (optional)":"Points clés (facultatif)","Professional":"Professionnel","Formal":"Formel","Friendly":"Amical","Persuasive":"Persuasif","Brief and direct":"Bref et direct","View multi-agent process":"Voir le processus multi-agent","Edit & send":"Modifier et envoyer","Close integrations":"Fermer les intégrations","Select a repository to view its details.":"Sélectionnez un dépôt pour afficher ses détails.","Nothing saved yet.":"Rien n’a encore été enregistré.","Delete all memories":"Supprimer toutes les mémoires","Saved":"Enregistré","Google account":"Compte Google","AI can make mistakes. Verify important information before making decisions.":"L’IA peut faire des erreurs. Vérifiez les informations importantes avant de prendre une décision.","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"Recherchez, analysez, développez des idées, codez et planifiez avec un assistant IA multi-agent.","Sign out":"Se déconnecter","Checking service…":"Vérification du service…","Review and send it yourself; emails are not sent automatically.":"Vérifiez et envoyez vous-même le message ; les e-mails ne sont pas envoyés automatiquement.","Information to include":"Informations à inclure","Choose AI mode":"Choisir le mode IA","Multi-agent (recommended)":"Multi-agent (recommandé)","Researcher · Research":"Chercheur · Recherche","Analyst · Analysis":"Analyste · Analyse","Writer · Writing":"Rédacteur · Rédaction","Fact Checker · Audit":"Vérificateur · Audit","Strategist · Strategy":"Stratège · Stratégie","Coder · Coding":"Développeur · Code","Planner · Planning":"Planificateur · Planification","Critic · Critique":"Critique · Évaluation","Summarizer · Summary":"Synthétiseur · Résumé","Translator · Translation":"Traducteur · Traduction","Text Analyst · Text analysis":"Analyste de texte · Analyse de texte","Manage BOR AI external service connections.":"Gérez les connexions aux services externes de BOR AI.","Repositories, code changes, commits, and deployments":"Dépôts, modifications de code, commits et déploiements","Check account connection":"Vérifier la connexion du compte","Repositories accessible through the BOR AI installation.":"Dépôts accessibles via l’installation BOR AI.","Visibility filter":"Filtre de visibilité","What is BOR AI?":"Qu’est-ce que BOR AI ?","What you can do":"Ce que vous pouvez faire","Privacy and control":"Confidentialité et contrôle","Use your own judgment.":"Faites preuve de discernement.","Official repository ↗":"Dépôt officiel ↗","Enable memory":"Activer la mémoire","Do not store sensitive data":"Ne stockez pas de données sensibles"});
  Object.assign(locales.de.messages, {"Today's usage":"Heutige Nutzung","Set priorities and define execution steps":"Prioritäten und Umsetzungsschritte festlegen","Evaluate options, risks, and trade-offs":"Optionen, Risiken und Zielkonflikte bewerten","Turn ideas into concrete concepts":"Ideen in konkrete Konzepte umwandeln","Reviews, debugging, and technical solutions":"Code-Reviews, Debugging und technische Lösungen","Enter = new line · press ↑ to send":"Enter = neue Zeile · zum Senden ↑ drücken","Prepare draft in chat":"Entwurf im Chat vorbereiten","Email draft generator":"E-Mail-Entwurf erstellen","Recipient (optional)":"Empfänger (optional)","Subject (optional)":"Betreff (optional)","Purpose / context *":"Zweck / Kontext *","Key points (optional)":"Wichtige Punkte (optional)","Professional":"Professionell","Formal":"Förmlich","Friendly":"Freundlich","Persuasive":"Überzeugend","Brief and direct":"Kurz und direkt","View multi-agent process":"Multi-Agent-Prozess anzeigen","Edit & send":"Bearbeiten und senden","Close integrations":"Integrationen schließen","Select a repository to view its details.":"Wähle ein Repository aus, um Details anzuzeigen.","Nothing saved yet.":"Noch nichts gespeichert.","Delete all memories":"Alle Erinnerungen löschen","Saved":"Gespeichert","Google account":"Google-Konto","AI can make mistakes. Verify important information before making decisions.":"KI kann Fehler machen. Überprüfe wichtige Informationen, bevor du Entscheidungen triffst.","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"Recherchiere, analysiere, entwickle Ideen, programmiere und plane mit einem Multi-Agent-KI-Assistenten.","Sign out":"Abmelden","Checking service…":"Dienst wird überprüft…","Review and send it yourself; emails are not sent automatically.":"Prüfe den Entwurf und sende ihn selbst; E-Mails werden nicht automatisch versendet.","Information to include":"Zu übermittelnde Informationen","Choose AI mode":"KI-Modus auswählen","Multi-agent (recommended)":"Multi-Agent (empfohlen)","Researcher · Research":"Researcher · Recherche","Analyst · Analysis":"Analyst · Analyse","Writer · Writing":"Writer · Schreiben","Fact Checker · Audit":"Fact Checker · Prüfung","Strategist · Strategy":"Strategist · Strategie","Coder · Coding":"Coder · Programmierung","Planner · Planning":"Planner · Planung","Critic · Critique":"Critic · Kritik","Summarizer · Summary":"Summarizer · Zusammenfassung","Translator · Translation":"Translator · Übersetzung","Text Analyst · Text analysis":"Text Analyst · Textanalyse","Manage BOR AI external service connections.":"Verwalte externe Dienstverbindungen von BOR AI.","Repositories, code changes, commits, and deployments":"Repositories, Codeänderungen, Commits und Deployments","Check account connection":"Kontoverbindung prüfen","Repositories accessible through the BOR AI installation.":"Über die BOR-AI-Installation zugängliche Repositories.","Visibility filter":"Sichtbarkeitsfilter","What is BOR AI?":"Was ist BOR AI?","What you can do":"Was du tun kannst","Privacy and control":"Datenschutz und Kontrolle","Use your own judgment.":"Nutze dein eigenes Urteilsvermögen.","Official repository ↗":"Offizielles Repository ↗","Enable memory":"Erinnerungen aktivieren","Do not store sensitive data":"Keine sensiblen Daten speichern"});
  Object.assign(locales.pt.messages, {"Today's usage":"Uso de hoje","Set priorities and define execution steps":"Defina prioridades e etapas de execução","Evaluate options, risks, and trade-offs":"Avalie opções, riscos e concessões","Turn ideas into concrete concepts":"Transforme ideias em conceitos concretos","Reviews, debugging, and technical solutions":"Revisões, depuração e soluções técnicas","Enter = new line · press ↑ to send":"Enter = nova linha · pressione ↑ para enviar","Prepare draft in chat":"Preparar rascunho no chat","Email draft generator":"Gerador de rascunhos de e-mail","Recipient (optional)":"Destinatário (opcional)","Subject (optional)":"Assunto (opcional)","Purpose / context *":"Objetivo / contexto *","Key points (optional)":"Pontos principais (opcional)","Professional":"Profissional","Formal":"Formal","Friendly":"Amigável","Persuasive":"Persuasivo","Brief and direct":"Breve e direto","View multi-agent process":"Ver processo multiagente","Edit & send":"Editar e enviar","Close integrations":"Fechar integrações","Select a repository to view its details.":"Selecione um repositório para ver os detalhes.","Nothing saved yet.":"Ainda não há nada salvo.","Delete all memories":"Excluir todas as memórias","Saved":"Salvo","Google account":"Conta do Google","AI can make mistakes. Verify important information before making decisions.":"A IA pode cometer erros. Verifique informações importantes antes de tomar decisões.","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"Pesquise, analise, desenvolva ideias, programe e planeje com um assistente de IA multiagente.","Sign out":"Sair","Checking service…":"Verificando serviço…","Review and send it yourself; emails are not sent automatically.":"Revise e envie por conta própria; os e-mails não são enviados automaticamente.","Information to include":"Informações a incluir","Choose AI mode":"Escolher modo de IA","Multi-agent (recommended)":"Multiagente (recomendado)","Researcher · Research":"Pesquisador · Pesquisa","Analyst · Analysis":"Analista · Análise","Writer · Writing":"Redator · Escrita","Fact Checker · Audit":"Verificador · Auditoria","Strategist · Strategy":"Estrategista · Estratégia","Coder · Coding":"Programador · Código","Planner · Planning":"Planejador · Planejamento","Critic · Critique":"Crítico · Avaliação","Summarizer · Summary":"Resumidor · Resumo","Translator · Translation":"Tradutor · Tradução","Text Analyst · Text analysis":"Analista de texto · Análise de texto","Manage BOR AI external service connections.":"Gerencie as conexões de serviços externos do BOR AI.","Repositories, code changes, commits, and deployments":"Repositórios, alterações de código, commits e implantações","Check account connection":"Verificar conexão da conta","Repositories accessible through the BOR AI installation.":"Repositórios acessíveis pela instalação do BOR AI.","Visibility filter":"Filtro de visibilidade","What is BOR AI?":"O que é o BOR AI?","What you can do":"O que você pode fazer","Privacy and control":"Privacidade e controle","Use your own judgment.":"Use seu próprio julgamento.","Official repository ↗":"Repositório oficial ↗","Enable memory":"Ativar memória","Do not store sensitive data":"Não armazene dados confidenciais"});
  Object.assign(locales.ja.messages, {"Today's usage":"本日の使用量","Set priorities and define execution steps":"優先事項と実行手順を設定","Evaluate options, risks, and trade-offs":"選択肢、リスク、トレードオフを評価","Turn ideas into concrete concepts":"アイデアを具体的なコンセプトにする","Reviews, debugging, and technical solutions":"レビュー、デバッグ、技術的な解決策","Enter = new line · press ↑ to send":"Enter = 改行 · ↑ キーで送信","Prepare draft in chat":"チャットで下書きを準備","Email draft generator":"メール下書き作成","Recipient (optional)":"宛先（任意）","Subject (optional)":"件名（任意）","Purpose / context *":"目的・背景 *","Key points (optional)":"重要なポイント（任意）","Professional":"ビジネス向け","Formal":"フォーマル","Friendly":"親しみやすい","Persuasive":"説得力のある表現","Brief and direct":"簡潔で直接的","View multi-agent process":"マルチエージェントの処理を表示","Edit & send":"編集して送信","Close integrations":"連携を閉じる","Select a repository to view its details.":"リポジトリを選択して詳細を表示してください。","Nothing saved yet.":"まだ保存されていません。","Delete all memories":"すべてのメモリを削除","Saved":"保存済み","Google account":"Google アカウント","AI can make mistakes. Verify important information before making decisions.":"AI は誤ることがあります。重要な判断をする前に情報を確認してください。","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"マルチエージェント AI アシスタントで、調査、分析、アイデア創出、コーディング、計画を行えます。","Sign out":"ログアウト","Checking service…":"サービスを確認中…","Review and send it yourself; emails are not sent automatically.":"内容を確認してご自身で送信してください。メールは自動送信されません。","Information to include":"含める情報","Choose AI mode":"AI モードを選択","Multi-agent (recommended)":"マルチエージェント（推奨）","Researcher · Research":"リサーチャー · 調査","Analyst · Analysis":"アナリスト · 分析","Writer · Writing":"ライター · 執筆","Fact Checker · Audit":"ファクトチェッカー · 検証","Strategist · Strategy":"ストラテジスト · 戦略","Coder · Coding":"コーダー · コーディング","Planner · Planning":"プランナー · 計画","Critic · Critique":"クリティック · 批評","Summarizer · Summary":"要約担当 · 要約","Translator · Translation":"翻訳担当 · 翻訳","Text Analyst · Text analysis":"テキスト分析担当 · テキスト分析","Manage BOR AI external service connections.":"BOR AI の外部サービス接続を管理します。","Repositories, code changes, commits, and deployments":"リポジトリ、コード変更、コミット、デプロイ","Check account connection":"アカウント接続を確認","Repositories accessible through the BOR AI installation.":"BOR AI インストールからアクセスできるリポジトリ。","Visibility filter":"公開範囲フィルター","What is BOR AI?":"BOR AI とは？","What you can do":"できること","Privacy and control":"プライバシーと管理","Use your own judgment.":"ご自身の判断でご利用ください。","Official repository ↗":"公式リポジトリ ↗","Enable memory":"メモリを有効にする","Do not store sensitive data":"機密情報を保存しないでください"});
  Object.assign(locales.ko.messages, {"Today's usage":"오늘 사용량","Set priorities and define execution steps":"우선순위와 실행 단계 설정","Evaluate options, risks, and trade-offs":"옵션, 위험 및 상충 관계 평가","Turn ideas into concrete concepts":"아이디어를 구체적인 개념으로 전환","Reviews, debugging, and technical solutions":"검토, 디버깅 및 기술적 해결책","Enter = new line · press ↑ to send":"Enter = 줄 바꿈 · ↑ 키를 눌러 전송","Prepare draft in chat":"채팅에서 초안 준비","Email draft generator":"이메일 초안 생성기","Recipient (optional)":"받는 사람(선택 사항)","Subject (optional)":"제목(선택 사항)","Purpose / context *":"목적 / 맥락 *","Key points (optional)":"핵심 사항(선택 사항)","Professional":"전문적","Formal":"격식 있는","Friendly":"친근한","Persuasive":"설득력 있는","Brief and direct":"간결하고 직접적인","View multi-agent process":"멀티 에이전트 과정 보기","Edit & send":"수정 후 보내기","Close integrations":"연동 닫기","Select a repository to view its details.":"세부 정보를 보려면 저장소를 선택하세요.","Nothing saved yet.":"아직 저장된 항목이 없습니다.","Delete all memories":"모든 메모리 삭제","Saved":"저장됨","Google account":"Google 계정","AI can make mistakes. Verify important information before making decisions.":"AI는 실수할 수 있습니다. 중요한 결정을 내리기 전에 정보를 확인하세요.","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"멀티 에이전트 AI 도우미로 조사, 분석, 아이디어 구상, 코딩 및 계획을 수행하세요.","Sign out":"로그아웃","Checking service…":"서비스 확인 중…","Review and send it yourself; emails are not sent automatically.":"내용을 검토한 후 직접 보내세요. 이메일은 자동으로 전송되지 않습니다.","Information to include":"포함할 정보","Choose AI mode":"AI 모드 선택","Multi-agent (recommended)":"멀티 에이전트(권장)","Researcher · Research":"리서처 · 조사","Analyst · Analysis":"애널리스트 · 분석","Writer · Writing":"라이터 · 글쓰기","Fact Checker · Audit":"팩트체커 · 검증","Strategist · Strategy":"전략가 · 전략","Coder · Coding":"코더 · 코딩","Planner · Planning":"플래너 · 계획","Critic · Critique":"비평가 · 검토","Summarizer · Summary":"요약 담당 · 요약","Translator · Translation":"번역가 · 번역","Text Analyst · Text analysis":"텍스트 분석가 · 텍스트 분석","Manage BOR AI external service connections.":"BOR AI 외부 서비스 연결을 관리합니다.","Repositories, code changes, commits, and deployments":"저장소, 코드 변경, 커밋 및 배포","Check account connection":"계정 연결 확인","Repositories accessible through the BOR AI installation.":"BOR AI 설치를 통해 접근할 수 있는 저장소입니다.","Visibility filter":"공개 범위 필터","What is BOR AI?":"BOR AI란?","What you can do":"할 수 있는 작업","Privacy and control":"개인정보 보호 및 제어","Use your own judgment.":"스스로 판단하여 사용하세요.","Official repository ↗":"공식 저장소 ↗","Enable memory":"메모리 활성화","Do not store sensitive data":"민감한 정보를 저장하지 마세요"});
  Object.assign(locales.zh.messages, {"Today's usage":"今日用量","Set priorities and define execution steps":"设定优先事项和执行步骤","Evaluate options, risks, and trade-offs":"评估选项、风险和权衡","Turn ideas into concrete concepts":"将想法转化为具体方案","Reviews, debugging, and technical solutions":"代码审查、调试和技术解决方案","Enter = new line · press ↑ to send":"Enter = 换行 · 按 ↑ 发送","Prepare draft in chat":"在聊天中准备草稿","Email draft generator":"邮件草稿生成器","Recipient (optional)":"收件人（选填）","Subject (optional)":"主题（选填）","Purpose / context *":"目的 / 背景 *","Key points (optional)":"要点（选填）","Professional":"专业","Formal":"正式","Friendly":"友好","Persuasive":"有说服力","Brief and direct":"简洁直接","View multi-agent process":"查看多智能体流程","Edit & send":"编辑并发送","Close integrations":"关闭集成","Select a repository to view its details.":"选择一个代码仓库以查看详情。","Nothing saved yet.":"尚未保存任何内容。","Delete all memories":"删除所有记忆","Saved":"已保存","Google account":"Google 账号","AI can make mistakes. Verify important information before making decisions.":"AI 可能会出错。做出重要决定前请核实相关信息。","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"使用多智能体 AI 助手进行研究、分析、构思、编程和规划。","Sign out":"退出登录","Checking service…":"正在检查服务…","Review and send it yourself; emails are not sent automatically.":"请自行检查并发送；邮件不会自动发送。","Information to include":"需要包含的信息","Choose AI mode":"选择 AI 模式","Multi-agent (recommended)":"多智能体（推荐）","Researcher · Research":"研究员 · 研究","Analyst · Analysis":"分析师 · 分析","Writer · Writing":"撰稿人 · 写作","Fact Checker · Audit":"事实核查员 · 审核","Strategist · Strategy":"策略师 · 战略","Coder · Coding":"程序员 · 编码","Planner · Planning":"规划师 · 规划","Critic · Critique":"评论员 · 评议","Summarizer · Summary":"摘要员 · 总结","Translator · Translation":"翻译员 · 翻译","Text Analyst · Text analysis":"文本分析师 · 文本分析","Manage BOR AI external service connections.":"管理 BOR AI 的外部服务连接。","Repositories, code changes, commits, and deployments":"代码仓库、代码更改、提交和部署","Check account connection":"检查账户连接","Repositories accessible through the BOR AI installation.":"可通过 BOR AI 安装访问的代码仓库。","Visibility filter":"可见性筛选","What is BOR AI?":"什么是 BOR AI？","What you can do":"你可以做什么","Privacy and control":"隐私与控制","Use your own judgment.":"请自行判断并谨慎使用。","Official repository ↗":"官方代码仓库 ↗","Enable memory":"启用记忆","Do not store sensitive data":"请勿存储敏感数据"});
  Object.assign(locales.ar.messages, {"Today's usage":"استخدام اليوم","Set priorities and define execution steps":"حدّد الأولويات وخطوات التنفيذ","Evaluate options, risks, and trade-offs":"قيّم الخيارات والمخاطر والمفاضلات","Turn ideas into concrete concepts":"حوّل الأفكار إلى مفاهيم ملموسة","Reviews, debugging, and technical solutions":"مراجعة الشيفرة وتصحيح الأخطاء والحلول التقنية","Enter = new line · press ↑ to send":"Enter = سطر جديد · اضغط ↑ للإرسال","Prepare draft in chat":"إعداد المسودة في المحادثة","Email draft generator":"منشئ مسودات البريد الإلكتروني","Recipient (optional)":"المستلم (اختياري)","Subject (optional)":"الموضوع (اختياري)","Purpose / context *":"الغرض / السياق *","Key points (optional)":"النقاط الرئيسية (اختياري)","Professional":"احترافي","Formal":"رسمي","Friendly":"ودي","Persuasive":"إقناعي","Brief and direct":"موجز ومباشر","View multi-agent process":"عرض عملية الوكلاء المتعددين","Edit & send":"تعديل وإرسال","Close integrations":"إغلاق عمليات التكامل","Select a repository to view its details.":"اختر مستودعًا لعرض تفاصيله.","Nothing saved yet.":"لا توجد عناصر محفوظة بعد.","Delete all memories":"حذف كل الذكريات","Saved":"تم الحفظ","Google account":"حساب Google","AI can make mistakes. Verify important information before making decisions.":"قد يخطئ الذكاء الاصطناعي. تحقّق من المعلومات المهمة قبل اتخاذ القرارات.","Research, analysis, ideas, coding, and planning with a multi-agent AI assistant.":"ابحث وحلّل وابتكر الأفكار واكتب الشيفرة وخطّط بمساعدة ذكاء اصطناعي متعدد الوكلاء.","Sign out":"تسجيل الخروج","Checking service…":"جارٍ التحقق من الخدمة…","Review and send it yourself; emails are not sent automatically.":"راجع الرسالة وأرسلها بنفسك؛ لا تُرسل رسائل البريد تلقائيًا.","Information to include":"المعلومات المطلوب تضمينها","Choose AI mode":"اختر وضع الذكاء الاصطناعي","Multi-agent (recommended)":"متعدد الوكلاء (موصى به)","Researcher · Research":"باحث · بحث","Analyst · Analysis":"محلل · تحليل","Writer · Writing":"كاتب · كتابة","Fact Checker · Audit":"مدقق حقائق · تدقيق","Strategist · Strategy":"استراتيجي · استراتيجية","Coder · Coding":"مبرمج · برمجة","Planner · Planning":"مخطط · تخطيط","Critic · Critique":"ناقد · تقييم","Summarizer · Summary":"ملخّص · تلخيص","Translator · Translation":"مترجم · ترجمة","Text Analyst · Text analysis":"محلل نصوص · تحليل النص","Manage BOR AI external service connections.":"إدارة اتصالات الخدمات الخارجية في BOR AI.","Repositories, code changes, commits, and deployments":"المستودعات وتغييرات الشيفرة وعمليات الإيداع والنشر","Check account connection":"التحقق من اتصال الحساب","Repositories accessible through the BOR AI installation.":"المستودعات التي يمكن الوصول إليها عبر تثبيت BOR AI.","Visibility filter":"تصفية مستوى الظهور","What is BOR AI?":"ما هو BOR AI؟","What you can do":"ما يمكنك فعله","Privacy and control":"الخصوصية والتحكم","Use your own judgment.":"استخدم حكمك الشخصي.","Official repository ↗":"المستودع الرسمي ↗","Enable memory":"تفعيل الذاكرة","Do not store sensitive data":"لا تحفظ بيانات حساسة"});
  // Bind the same canonical UI keys across locales; retain user-authored content as data.
  const keys=["id","en","es","fr","de","pt","ja","ko","zh","ar"];
  for(const row of (window.BORUI_EXTRA||[])){
    if(!Array.isArray(row)||row.length!==keys.length||row.some(x=>typeof x!=="string"))continue;
    const [source,english]=row;
    idToEnglish[source]=english;
    locales.en.messages[source]=english;
    locales.en.messages[english]=english;
    for(let i=2;i<keys.length;i++)locales[keys[i]].messages[english]=row[i];
    locales.id.messages[english]=source;
  }
  const titleKeywords=new Set(["ringkas","rangkum","summarize","resume","résumer","resumir","analisis","analysis","buat cv"]);
  const uiExtra={"Masuk dengan kode cadangan":"Sign in with a recovery code",
"— lampiran chat dan gambar buatan AI disalin ke Library, riwayat chat tersimpan di server dan hanya ditampilkan untuk akun Anda. Bisa dihapus kapan saja.":"— chat attachments and AI images are copied to Library; chat history is stored on the server and shown only to your account. You can delete it anytime.",
"— tanpa akun. Chat tidak disimpan dan hilang saat halaman dimuat ulang.":"— no account. Chats are not saved and disappear when you reload.",
"Lihat paket & harga BOR AI":"See BOR AI plans & pricing",
"Pembayaran dan pengembalian dana":"Payments and refunds",
"BOR AI menyiapkan instruksi draft di kolom chat. Periksa dan kirim sendiri; email tidak dikirim otomatis.":"BOR AI prepares a draft instruction in the chat box. Review and send it yourself; no email is sent automatically.",
"Buat / edit gambar":"Create / edit image",
"Prompt dan foto edit dikirim ke OpenAI. Sumber edit dihapus setelah pemrosesan; hasil disimpan hingga 7 hari. Edit HD bersifat generatif dan dapat mengubah detail.":"Prompts and edit photos are sent to OpenAI. Edit sources are deleted after processing; results are kept for up to 7 days. HD edits are generative and may change details.",
"Proses gambar":"Process image",
"Status akun":"Account status",
"Pemeriksaan ini hanya-baca. Saldo kredit dan hak berbayar tidak ditampilkan atau diubah.":"This check is read-only. Credit balance and paid entitlements are not shown or changed.",
"Simpan dan unduh file kamu":"Save and download your files",
"Kode ini dapat dipakai sekali untuk masuk ke akun Anda. Simpan di tempat aman saat ditampilkan. Membuat kode baru membatalkan kode lama.":"This code can be used once to sign in. Store it safely when shown. Creating a new code cancels the old one.",
"Buat kode cadangan baru":"Create new recovery code",
"Pembuatan dan edit gambar, jika diaktifkan, mengirim prompt dan foto sumber edit ke OpenAI. Sumber edit dihapus setelah pemrosesan. Hasil tersedia hingga 7 hari dan dapat dihapus dari menu My images. Penghapusan riwayat chat tidak menghapus galeri gambar; hapus hasil melalui galeri.":"Image creation and editing, when enabled, send the prompt and source photo to OpenAI. Sources are deleted after processing. Results are available for up to 7 days and can be deleted from My images. Deleting chat history does not delete the image gallery.",
"Membaca tautan publik yang dikirim pengguna bila layanan ekstraksi aman dikonfigurasi. URL privat, ber-token, atau yang memerlukan login tidak didukung.":"Reads public links you send when safe extraction is configured. Private, tokenized or login-only URLs are not supported.",
"Status diambil langsung dari konfigurasi server, bukan jaminan setiap halaman berhasil dibaca.":"Status comes from server configuration; it does not guarantee every page can be read.",
"Mengisi formulir, melakukan klik, atau mengubah data di website memerlukan browser terisolasi dan persetujuan pengguna.":"Filling forms, clicking or changing website data needs an isolated browser and your approval.",
"Belum tersedia":"Not available yet",
"BOR AI tidak melakukan tindakan website otomatis hanya karena pengguna mengirim URL.":"BOR AI does not act on websites just because you send a URL.",
"BOR AI hanya menampilkan repository yang dapat diakses melalui GitHub App. Membuka repository tidak mengubah kode.":"BOR AI only shows repositories accessible through the GitHub App. Opening a repository does not change code.",
"Buat audio":"Create audio",
"Unduh WAV":"Download WAV",
"Ruang kerja AI untuk membantu kamu berpikir, meneliti, menganalisis, dan membangun sesuatu dengan lebih terarah.":"An AI workspace to help you think, research, analyze and build with more focus.",
"BOR AI adalah platform asisten AI berbasis teks yang menggabungkan Coordinator dan berbagai specialist agents. Tujuannya bukan sekadar menjawab pertanyaan, tetapi membantu mengerjakan tugas melalui alur kerja yang lebih terstruktur.":"BOR AI is a text-based AI assistant that combines a Coordinator with specialist agents to work through tasks in a more structured way.",
"Coordinator dapat mengarahkan tugas kompleks melalui Researcher, Analyst, Fact Checker, dan Writer.":"The Coordinator can route complex tasks through Researcher, Analyst, Fact Checker and Writer.",
"Ekstraksi PDF lokal dan OCR lokal untuk hasil scan (maksimal 10 halaman).":"Local PDF extraction and local OCR for scans (up to 10 pages).",
"Analisis file CSV dan Excel (.xlsx) hingga 5 MB. Workbook Excel dibatasi 10 sheet dan 10.000 baris data; statistik dihitung secara lokal.":"CSV and Excel (.xlsx) analysis up to 5 MB. Workbooks are limited to 10 sheets and 10,000 rows; statistics are computed locally.",
"Ekstraksi teks lokal dari presentasi .pptx hingga 5 MB dan maksimal 80 slide.":"Local text extraction from .pptx up to 5 MB and 80 slides.",
"Ekstraksi paragraf lokal dari dokumen .docx hingga 5 MB; gambar, header/footer, komentar, dan objek tertanam tidak dibaca.":"Local paragraph extraction from .docx up to 5 MB; images, headers/footers, comments and embedded objects are not read.",
"PDF, CSV, Excel, dan PowerPoint dibaca di browser; file mentah tidak dikirim atau disimpan oleh server BOR AI. Teks hasil ekstraksi/analisis dikirim ke layanan AI hanya saat kamu mengajukan pertanyaan.":"PDF, CSV, Excel and PowerPoint are read in your browser; raw files are not sent to or stored by BOR AI. Extracted text is sent to the AI only when you ask a question.",
"AI dapat menghasilkan informasi yang keliru atau tidak lengkap. Periksa kembali informasi penting sebelum mengambil keputusan. Fitur dan ketersediaan layanan dapat berubah.":"AI can be wrong or incomplete. Check important information before deciding. Features and availability may change.",
"Nama proyek":"Project name",
"Buat proyek":"Create project",
"Gunakan artefak kode tersimpan dan byte yang sesuai. Draft menunggu persetujuan; tidak membuat pull request.":"Use saved code artifacts and matching bytes. Drafts wait for approval and do not create pull requests.",
"Isi artefak yang telah diperiksa":"Reviewed artifact content",
"Saya telah memeriksa isi ini.":"I have reviewed this content.",
"Simpan draft review":"Save review draft",
"Muat ulang":"Reload",
"Buat dan kerjakan tugas lewat chat. Hasilnya muncul di sini.":"Create and run tasks from chat. Results appear here.",
"Riwayat pekerjaan yang tercatat di BOR Core. Riwayat bukan bukti bahwa seluruh kemampuan sudah dapat dijalankan.":"Task history recorded in BOR Core. History does not prove every capability can run yet.",
"Jadwal review tercatat · tanpa tindakan eksternal":"Saved review schedule · no external actions",
"Eksekusi otomatis belum aktif. Persetujuan jadwal hanya menyimpan konfigurasi.":"Automatic execution is not active. Approving a schedule only saves its configuration.",
"Memori menyimpan hal yang":"Memory keeps things you",
"minta untuk diingat, supaya jawaban lebih sesuai. Nonaktif secara default. BOR AI tidak menebak atau menyimpan apa pun tanpa kamu minta.":"ask it to remember, so answers fit you better. Off by default. BOR AI does not guess or save anything unless you ask.",
"(sandi, kesehatan, agama, politik, keuangan, nomor identitas). Kamu bisa menghapus satu per satu atau semuanya kapan saja.":"(passwords, health, religion, politics, finances, ID numbers). You can delete items one by one or all at once.",
"Belum ada yang tersimpan. Kamu juga bisa mengetik di chat: \"Ingat bahwa aku suka kopi tanpa gula\".":"Nothing saved yet. You can also type in chat: \"Remember that I like coffee without sugar\".",
"Hapus semua memori personal":"Delete all personal memory",
"Khusus percakapan aktif yang tersimpan. Tidak dipakai di chat lain. Memerlukan memori akun aktif dan persetujuan terpisah. Nonaktifkan untuk menghentikan penggunaan; hapus untuk menghilangkan isi dari penyimpanan memori aktif.":"For this saved conversation only. Not used in other chats. Needs account memory on and separate consent. Turn off to stop using it; delete to remove it from active memory.",
"Aktifkan memori untuk chat ini":"Enable memory for this chat",
"Tersimpan dalam workspace":"Saved in workspace",
"Hapus semua memori chat ini":"Delete all memory for this chat",
"Unduh salinan JSON":"Download JSON copy",
"Pulihkan salinan JSON ke chat ini":"Restore a JSON copy to this chat",
"Pemulihan hanya menambahkan isi yang belum ada. Tidak mengganti data atau mengaktifkan memori otomatis. Salinan unduhan dapat berisi informasi pribadi; simpan di tempat aman.":"Restoring only adds missing items. It does not replace data or enable memory. Downloaded copies may contain personal information.",
"Muat ulang memori workspace":"Reload workspace memory",
"Masuk untuk membuka modul":"Sign in to open this module",
"Buka profil dan pengaturan akun":"Open profile and account settings",
"Ke jawaban terbaru / Jump to latest":"Jump to latest",
"Ke jawaban terbaru":"Jump to latest answer",
"Tutup generator email":"Close email generator",
"Nama atau tim penerima":"Recipient name or team",
"Apa tujuan email dan situasinya?":"What is the email for?",
"Pesan untuk AI":"Message for the AI",
"Muat ulang penggunaan":"Reload usage",
"Status akun billing":"Billing account status",
"Muat ulang status akun":"Reload account status",
"Tutup repository":"Close repositories",
"Cari nama repository...":"Search repository name...",
"Teks untuk dibacakan":"Text to read aloud",
"Tutup Tentang BOR AI":"Close About BOR AI",
"Kembali ke daftar proyek":"Back to project list",
"Proyek baru":"New project",
"Cari proyek":"Search projects",
"Obrolan baru di proyek ini":"New chat in this project",
"Kirim":"Send",
"mis. Panggil aku Budi dan jawab singkat":"e.g. Call me Budi and keep answers short",
"Hal yang ingin diingat":"Something to remember",
"Preferensi atau konteks proyek":"Preference or project context",
"Tutup":"Close",
"Tutup menu":"Close menu",
"Masuk untuk melihat Tasks":"Sign in to see Tasks",
"Buka menu":"Open menu",
"Unduh":"Download",
"Apa yang perlu diperbaiki? (opsional)":"What should be improved? (optional)",
"Layanan tidak dapat dicek":"Service cannot be checked",
"Salin checklist":"Copy checklist",
"Unduh .md":"Download .md",
"Memuat detail…":"Loading details…",
"Status detail tidak konsisten. Muat ulang riwayat pekerjaan.":"Inconsistent detail status. Reload task history.",
"Muat ulang detail":"Reload details",
"Detail tugas tidak dapat dimuat.":"Task details could not be loaded.",
"Memuat jadwal…":"Loading schedules…",
"Perubahan belum terkonfirmasi. Muat ulang untuk memeriksa status sebelum mencoba lagi.":"Change not confirmed. Reload to check the status before retrying.",
"Review tercatat selesai. Muat ulang daftar.":"Review marked complete. Reload the list.",
"Menyimpan persetujuan…":"Saving approval…",
"Jadwal tersimpan. Muat ulang daftar.":"Schedule saved. Reload the list.",
"Proposal tidak dikonfirmasi. Muat ulang daftar.":"Proposal not confirmed. Reload the list.",
"Workspace untuk jadwal baru:":"Workspace for new schedule:",
"Daftar jadwal belum tersedia. Coba lagi.":"Schedules are unavailable. Try again.",
"Memuat riwayat pekerjaan…":"Loading task history…",
"Riwayat pekerjaan Studio belum tersedia.":"Studio task history is unavailable.",
"Riwayat tugas tidak dapat dimuat. Coba lagi.":"Task history could not be loaded. Try again.",
"Memuat data…":"Loading…",
"Buka chat":"Open chat",
"Buka proyek":"Open project",
"Data tidak dapat dimuat. Coba lagi.":"Could not load data. Try again.",
"Proyek":"Projects",
"Contoh: Pakai bahasa Indonesia baku dan sitasi APA.":"Example: Use formal English and APA citations.",
"Simpan instruksi":"Save instructions",
"Tersimpan.":"Saved.",
"Belum tersimpan. Coba lagi.":"Not saved. Try again.",
"Belum terhapus. Coba lagi.":"Not deleted. Try again.",
"Chat belum dibuat. Coba lagi.":"Chat not created. Try again.",
"Menyimpan…":"Saving…",
"Penyimpanan belum terkonfirmasi. Muat ulang sebelum mencoba kembali.":"Save not confirmed. Reload before trying again.",
"Memuat bukti riset…":"Loading research evidence…",
"Bukti riset tidak tersedia.":"Research evidence unavailable.",
"Laporan belum dapat diunduh. Coba lagi.":"The report could not be downloaded. Try again.",
"Simpan laporan ke workspace":"Save report to workspace",
"Memeriksa laporan tersimpan…":"Checking saved report…",
"Status laporan belum dapat diperiksa.":"Report status could not be checked.",
"Menyimpan laporan…":"Saving report…",
"Penyimpanan belum terkonfirmasi. Periksa status sebelum mencoba lagi.":"Save not confirmed. Check the status before retrying.",
"Periksa bukti dan catat tugas":"Check evidence and record task",
"Status pemeriksaan belum terkonfirmasi. Coba lagi.":"Check not confirmed. Try again.",
"Bukti riset belum dapat dimuat.":"Research evidence could not be loaded.",
"Buka di GitHub ↗":"Open on GitHub ↗",
"Hapus":"Delete",
"Buka percakapan yang tersimpan untuk mengelola memori workspace.":"Open a saved conversation to manage workspace memory.",
"Memuat memori workspace…":"Loading workspace memory…",
"Kapasitas AI bersama tidak mencukupi saat ini. Kuota akun yang tersisa belum tentu dapat digunakan sebelum kapasitas tersedia.":"Shared AI capacity is limited right now. Your remaining allowance may be usable once capacity returns.",
"Kapasitas AI bersama belum dapat dipastikan.":"Shared AI capacity could not be verified.",
"Masuk untuk melihat kuota akun dan menyimpan riwayat.":"Sign in to see your limits and save history.",
"Hapus chat":"Delete chat",
"Dialihkan ke":"Redirected to",
"Proses alat yang digunakan":"Tools used",
"Draf formulir siap. Belum dibuat di Google; kamu perlu menjalankan script dan meninjau link sebelum membagikannya.":"Form draft ready. Not yet created in Google; run the script and review the link before sharing.",
"Salin Google Apps Script":"Copy Google Apps Script",
"Buka Google Apps Script":"Open Google Apps Script",
"Buat langsung di Google Forms":"Create directly in Google Forms",
"Pembuatan langsung belum berhasil. Periksa apakah Google Forms API dan izin OAuth telah diaktifkan untuk aplikasi. Alternatif: salin Apps Script.":"Direct creation failed. Check that the Google Forms API and OAuth permission are enabled, or copy the Apps Script.",
"Dokumen PDF yang dibaca:":"PDF documents read:",
"Spreadsheet yang dianalisis:":"Spreadsheets analyzed:",
"Presentasi yang dianalisis:":"Presentations analyzed:",
"Dokumen Word yang dianalisis:":"Word documents analyzed:",
"Pemeriksaan status belum tersedia. Jangan kirim ulang secara otomatis.":"Status check unavailable. Do not resend automatically.",
"Pratinjau belum selesai · belum dikonfirmasi tersimpan":"Preview incomplete · not confirmed as saved",
"↻ Coba lagi":"↻ Try again",
"Ambil dari Library":"Add from Library",
"Memuat file…":"Loading files…",
"Simpan ke Library":"Save to Library",
"Tersimpan di Library":"Saved to Library",
"Hapus gambar":"Delete image",
"Mengunggah dan mengantrekan gambar…":"Uploading and queueing image…",
"Memuat gambar…":"Loading images…",
"Tidak ada konten untuk disalin.":"Nothing to copy.",
"Clipboard tidak tersedia.":"Clipboard unavailable.",
"Tidak ada konten untuk diunduh.":"Nothing to download.",
"Dokumen tidak dapat disiapkan untuk dicetak.":"The document could not be prepared for printing.",
"Tidak ada konten untuk dicetak.":"Nothing to print.",
"Belum ada pesan untuk dicetak.":"No messages to print yet.",
"Tidak ditemukan item daftar untuk dijadikan checklist.":"No list items found for a checklist.",
"Belum ada pesan untuk diekspor.":"No messages to export yet.",
"Percakapan berhasil diekspor.":"Conversation exported.",
"Workspace untuk jadwal baru":"Workspace for new schedule",
"Instruksi proyek":"Project instructions",
"Tambah file sumber":"Add source file",
"Hapus sumber":"Remove source",
"Status laporan tersimpan":"Saved report status",
"Berhasil masuk dengan kode cadangan. Buat kode baru dari profil.":"Signed in with recovery code. Create a new one from your profile.",
"Masuk dengan Google terlebih dahulu.":"Sign in with Google first.",
"Masuk dengan akun Google terlebih dahulu.":"Sign in with a Google account first.",
"Chat tidak ditemukan":"Chat not found",
"Hapus memori workspace:":"Delete workspace memory:",
"Hapus memori:":"Delete memory:",
"Masuk dengan Google untuk memakai Memori.":"Sign in with Google to use Memory.",
"Opsi percakapan":"Conversation options",
"Muat lebih banyak percakapan":"Load more conversations",
"Percakapan panjang: hanya 500 pesan terakhir yang ditampilkan.":"Long conversation: only the last 500 messages are shown.",
"Script berhasil disalin. Jalankan di akun Google milikmu.":"Script copied. Run it in your own Google account.",
"Gagal menyalin script. Periksa izin clipboard browser.":"Could not copy the script. Check clipboard permission.",
"Masuk menggunakan akun Google di BOR AI untuk membuat formulir langsung.":"Sign in with Google to create forms directly.",
"Rancangan formulir tidak valid. Gunakan salinan Apps Script.":"Invalid form design. Use the Apps Script copy.",
"Izin Google Forms belum tersedia. Gunakan salinan Apps Script atau periksa konfigurasi Google Cloud.":"Google Forms permission unavailable. Use the Apps Script copy or check Google Cloud setup.",
"Gagal membuka izin Google Forms. Periksa konfigurasi aplikasi.":"Could not open Google Forms permission. Check the app setup.",
"Akun BOR AI telah keluar. Tidak ada perubahan formulir.":"You signed out of BOR AI. No form changes were made.",
"Library penuh: file tidak disimpan.":"Library full: file not saved.",
"Tasks belum siap. Muat ulang halaman.":"Tasks is not ready. Reload the page.",
"Untuk buat/edit gambar, gunakan alur gambar khusus. Edit hanya mendukung satu foto sumber; lampiran lain tetap terpasang.":"Use the image flow to create or edit images. Editing supports one source photo; other attachments stay.",
"Selesai dalam":"Done in",
"Permintaan gagal":"Request failed",
"Unggah ulang file untuk membuat ulang jawaban. Berkas asli tidak disimpan BOR AI.":"Upload the file again to regenerate. BOR AI does not keep the original.",
"Kirim pesan terlebih dahulu agar chat tersimpan sebelum disematkan.":"Send a message first so the chat is saved before pinning.",
"Chat belum tersimpan di akun.":"Chat not saved to your account yet.",
"Masuk dengan akun Google untuk membuat atau mengedit gambar.":"Sign in with Google to create or edit images.",
"Fitur buat/edit gambar belum aktif di BOR AI saat ini.":"Image creation and editing is not active in BOR AI yet.",
"Unggah foto atau buat gambar terlebih dahulu untuk diedit.":"Upload a photo or create an image first.",
"Tulis instruksi, lalu kirim untuk melihat biaya.":"Type an instruction, then send to see the cost.",
"Pekerjaan gambar diterima. Buka Gambar saya untuk memantau hasil.":"Image job accepted. Open My images to follow it.",
"Masuk untuk membuka gambar Anda.":"Sign in to open your images.",
"Paket aktif:":"Active plan:",
"Perpanjangan dilakukan manual. Auto-renewal belum tersedia.":"Renewal is manual. Auto-renewal is not available yet.",
"Pengelolaan pembayaran belum tersedia pada environment ini.":"Payment management is not available in this environment.",
"Data paket aktif belum dapat diverifikasi.":"Active plan data could not be verified.",
"Tautan pembayaran belum dapat digunakan. Periksa status tagihan.":"Payment link cannot be used yet. Check the invoice status.",
"Mengarahkan ke halaman pembayaran DOKU…":"Redirecting to DOKU payment…",
"Jika tidak dialihkan, buka tautan pembayaran DOKU.":"If you are not redirected, open the DOKU payment link.",
"Tagihan tidak ditemukan pada akun ini.":"Invoice not found on this account.",
"Tagihan belum dibayar.":"Invoice not paid.",
"Tagihan belum dibayar. Jika tautan belum tersedia, tunggu sampai kedaluwarsa.":"Invoice not paid. If there is no link yet, wait until it expires.",
"Status belum dapat dipastikan. Coba periksa lagi.":"Status unknown. Check again.",
"Status belum dapat diverifikasi. Jangan buat tagihan lain.":"Status cannot be verified. Do not create another invoice.",
"Riwayat pembayaran":"Payment history",
"Muat transaksi berikutnya":"Load more transactions",
"Memuat riwayat pembayaran…":"Loading payment history…",
"Riwayat pembayaran belum dapat dimuat.":"Payment history could not be loaded.",
"Memeriksa status akun…":"Checking account status…",
"Sesi Google tidak aktif. Masuk kembali untuk memeriksa status akun.":"Google session inactive. Sign in again to check your account.",
"Pemeriksaan status akun belum tersedia di server.":"Account status check is not available on the server.",
"Status akun belum dapat dimuat. Coba lagi sebentar.":"Account status could not be loaded. Try again shortly.",
"Respons status akun tidak valid. Data billing tidak ditampilkan.":"Invalid account status response. Billing data is not shown.",
"Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.":"Cannot reach the server. Check your connection and try again.",
"Kredit terpakai dan dicadangkan":"Credits used and reserved",
"Setiap hari jam 8 pagi cari berita AI terbaru":"Find the latest AI news every day at 8 am",
"Instruksi dan jadwal baru":"New instructions and schedule",
"Kembali ke chat":"Back to chat",
"Simpan file di akun Google kamu dan pakai lagi kapan saja.":"Keep files in your Google account and reuse them anytime.",
"Cari file":"Search files",
"Cari":"Search",
"Unggah file":"Upload file",
"Maksimal 20 MB per file":"Up to 20 MB per file",
"Muat lebih banyak":"Load more",
"Memuat Library…":"Loading Library…",
"Tidak ada file.":"No files yet. Upload your first one above.",
"Mengunggah file…":"Uploading…",
"Preview":"Preview",
"Hapus file ini?":"Delete this file?",
"Masuk dengan akun Google di halaman chat dulu.":"Sign in with Google on the chat page first.",
"Tempat melanjutkan pekerjaan. Setiap chat atau proyek yang punya tugas muncul di sini; ketuk untuk membukanya lagi.":"Pick up where you left off. Chats and projects that have tasks appear here; tap to open one again.",
"Tersedia":"Available",
"Proyek kamu":"Your projects",
"Chat dengan tugas":"Chats with tasks",
"Belum ada apa-apa di sini. Minta BOR AI mengerjakan tugas di chat, lalu hasilnya muncul di halaman ini.":"Nothing here yet. Ask BOR AI to do a task in chat and it will show up on this page."};
  for(const [id,en] of Object.entries(uiExtra)){idToEnglish[id]??=en;locales.en.messages[id]??=en;}
  const supported = Object.keys(locales);
  const preference = () => { try { return localStorage.getItem(STORAGE_KEY) || "auto"; } catch { return "auto"; } };
  const detect = () => {
    const candidates = navigator.languages?.length ? navigator.languages : [navigator.language || "en"];
    for (const candidate of candidates) {
      const raw=String(candidate).toLowerCase();
      const code=raw.split("-")[0];
      if (code==="zh") return "zh";
      if (code==="pt") return "pt";
      if (supported.includes(code)) return code;
    }
    return "en";
  };
  let active="en";
  const translate = (value) => {
    const key=aliases[value] || value;
    const canonical=idToEnglish[key] || key;
    return extraTranslations[active]?.[value] || locales[active]?.messages[canonical] || (active==="id" ? value : canonical);
  };
  const shouldSkip = (node) => {
    const parent=node.parentElement;
    return !parent || parent.closest("script,style,code,pre,.message-text,.lib-name,#workspaceModulesList strong,[data-no-translate]");
  };
  const translateTree = (root=document.body) => {
    if (!root) return;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let node;
    while((node=walker.nextNode())) {
      if(shouldSkip(node)) continue;
      const raw=node.nodeValue;
      const trimmed=raw.trim();
      if(!trimmed) continue;
      const translated=translate(trimmed);
      if(translated!==trimmed) node.nodeValue=raw.replace(trimmed,translated);
    }
    const attributeSelector="input[placeholder],textarea[placeholder],button[title],[aria-label]";
    const elements=[];
    if(root.matches?.(attributeSelector)) elements.push(root);
    elements.push(...(root.querySelectorAll?.(attributeSelector)||[]));
    elements.forEach(el=>{
      for(const attr of ["placeholder","title","aria-label"]) {
        const value=el.getAttribute(attr);
        if(value) { const t=translate(value); if(t!==value) el.setAttribute(attr,t); }
      }
    });
  };
  const apply = (choice=preference()) => {
    active=choice==="auto" ? detect() : (supported.includes(choice)?choice:"en");
    const locale=locales[active];
    document.documentElement.lang=active;
    document.documentElement.dir=locale.dir;
    document.documentElement.dataset.language=active;
    document.documentElement.dataset.direction=locale.dir;
    translateTree();
    const heading=document.querySelector("#welcome h1");
    if(heading) heading.textContent=translate("Apa yang ingin kamu kerjakan?");
    const picker=document.querySelector("#languagePreference");
    if(picker){picker.value=choice;if(picker.parentElement)picker.parentElement.dataset.label=translate("Bahasa");}
    const prompt=document.querySelector("#prompt");
    if(prompt) prompt.placeholder=translate("Tulis pesan untuk BOR AI…");
  };
  const init = () => {
    const topbar=document.querySelector("#workspacePreferences") || document.querySelector(".topbar-actions");
    if(topbar&&!document.querySelector("#languagePreference")) {
      const wrap=document.createElement("label");wrap.className="language-picker";wrap.setAttribute("aria-label","Display language");
      const select=document.createElement("select");select.id="languagePreference";select.title="Display language";
      select.innerHTML='<option value="auto">🌐 Automatic</option><option value="en">English</option><option value="id">Bahasa Indonesia</option><option value="es">Español</option><option value="fr">Français</option><option value="de">Deutsch</option><option value="pt">Português (Brasil)</option><option value="ja">日本語</option><option value="ko">한국어</option><option value="zh">简体中文</option><option value="ar">العربية</option>';
      select.addEventListener("change",()=>{try{localStorage.setItem(STORAGE_KEY,select.value)}catch{};apply(select.value);location.reload()});
      wrap.append(select);topbar.prepend(wrap);
    }
    apply();
    const observer=new MutationObserver(records=>{for(const record of records){if(record.type==="childList"){record.addedNodes.forEach(n=>{if(n.nodeType===Node.TEXT_NODE){if(!shouldSkip(n)){const t=n.nodeValue.trim(),v=translate(t);if(t&&t!==v)n.nodeValue=n.nodeValue.replace(t,v)}}else if(n.nodeType===Node.ELEMENT_NODE)translateTree(n)})}else if(record.type==="characterData"&&!shouldSkip(record.target)){const t=record.target.nodeValue.trim(),v=translate(t);if(t&&t!==v)record.target.nodeValue=record.target.nodeValue.replace(t,v)}else if(record.type==="attributes"){const el=record.target,attr=record.attributeName,value=el.getAttribute(attr);if(value){const translated=translate(value);if(translated!==value)el.setAttribute(attr,translated)}}}});
    observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:["title","aria-label","placeholder"]});
  };
  const translateTitle=(value)=>{
    const original=String(value||"");
    // Only exact generic action names are safe to localize without changing
    // users' proper nouns or issuing additional paid LLM calls.
    const key=original.trim().toLowerCase();
    if(!titleKeywords.has(key))return original;
    if(key==="rangkum")return active==="en"?"Summarize":original;
    if(key==="buat cv")return active==="en"?"Create a CV":original;
    const normalized=key==="resume"||key==="resumir"||key==="résumer"||key==="summarize"?"ringkas":key;
    const label=translate(normalized);
    return /^[A-Z]/.test(original)?label.charAt(0).toUpperCase()+label.slice(1):label;
  };
  window.BORLocale={get current(){return active},get preference(){return preference()},get direction(){return locales[active]?.dir||"ltr"},apply,translate,translateTitle};
  if(document.readyState==="loading") document.addEventListener("DOMContentLoaded",init,{once:true}); else init();
})();
