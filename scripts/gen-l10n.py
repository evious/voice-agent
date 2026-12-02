import json
import os

LOCALES = ["es", "pt-br", "fr", "de", "it", "ru", "zh-cn", "ja"]

# English source -> translations per locale
MESSAGES = {
    "Dictate": {
        "es": "Dictar", "pt-br": "Ditar", "fr": "Dicter", "de": "Diktieren",
        "it": "Dettare", "ru": "Диктовать", "zh-cn": "听写", "ja": "音声入力",
    },
    "Record and paste the transcription": {
        "es": "Grabar y pegar la transcripción", "pt-br": "Gravar e colar a transcrição",
        "fr": "Enregistrer et coller la transcription", "de": "Aufnehmen und Transkript einfügen",
        "it": "Registra e incolla la trascrizione", "ru": "Записать и вставить расшифровку",
        "zh-cn": "录音并粘贴转录文本", "ja": "録音して文字起こしを貼り付け",
    },
    "Stop dictation": {
        "es": "Parar dictado", "pt-br": "Parar ditado", "fr": "Arrêter la dictée",
        "de": "Diktat stoppen", "it": "Interrompi dettatura", "ru": "Остановить диктовку",
        "zh-cn": "停止听写", "ja": "音声入力を停止",
    },
    "Stop and transcribe": {
        "es": "Parar y transcribir", "pt-br": "Parar e transcrever", "fr": "Arrêter et transcrire",
        "de": "Stoppen und transkribieren", "it": "Interrompi e trascrivi",
        "ru": "Остановить и расшифровать", "zh-cn": "停止并转写", "ja": "停止して文字起こし",
    },
    "Read": {
        "es": "Leer", "pt-br": "Ler", "fr": "Lire", "de": "Vorlesen",
        "it": "Leggi", "ru": "Читать", "zh-cn": "朗读", "ja": "読み上げ",
    },
    "Read the last answer aloud": {
        "es": "Leer la última respuesta en voz alta",
        "pt-br": "Ler a última resposta em voz alta",
        "fr": "Lire la dernière réponse à voix haute",
        "de": "Die letzte Antwort vorlesen",
        "it": "Leggi l'ultima risposta ad alta voce",
        "ru": "Прочитать последний ответ вслух",
        "zh-cn": "朗读上一条回答", "ja": "最後の回答を読み上げる",
    },
    "Stop reading": {
        "es": "Parar lectura", "pt-br": "Parar leitura", "fr": "Arrêter la lecture",
        "de": "Vorlesen stoppen", "it": "Interrompi lettura", "ru": "Остановить чтение",
        "zh-cn": "停止朗读", "ja": "読み上げを停止",
    },
    "Stop speaking": {
        "es": "Detener la lectura", "pt-br": "Parar a fala", "fr": "Arrêter la lecture",
        "de": "Sprachausgabe stoppen", "it": "Interrompi la lettura",
        "ru": "Остановить озвучивание", "zh-cn": "停止语音", "ja": "読み上げを停止",
    },
    "Preparing…": {
        "es": "Preparando…", "pt-br": "Preparando…", "fr": "Préparation…",
        "de": "Vorbereitung…", "it": "Preparazione…", "ru": "Подготовка…",
        "zh-cn": "准备中…", "ja": "準備中…",
    },
    "Transcribing…": {
        "es": "Transcribiendo…", "pt-br": "Transcrevendo…", "fr": "Transcription…",
        "de": "Transkribiere…", "it": "Trascrizione…", "ru": "Расшифровка…",
        "zh-cn": "转写中…", "ja": "文字起こし中…",
    },
    "text copied to the clipboard": {
        "es": "texto copiado al portapapeles",
        "pt-br": "texto copiado para a área de transferência",
        "fr": "texte copié dans le presse-papiers",
        "de": "Text in die Zwischenablage kopiert",
        "it": "testo copiato negli appunti",
        "ru": "текст скопирован в буфер обмена",
        "zh-cn": "文本已复制到剪贴板", "ja": "テキストをクリップボードにコピーしました",
    },
    "no speech was recognised": {
        "es": "no se reconoció nada", "pt-br": "nenhuma fala reconhecida",
        "fr": "aucune parole reconnue", "de": "keine Sprache erkannt",
        "it": "nessun parlato riconosciuto", "ru": "речь не распознана",
        "zh-cn": "未识别到语音", "ja": "音声が認識されませんでした",
    },
    "I cannot find the last answer. Select some text and try again.": {
        "es": "no encuentro la última respuesta. Selecciona un texto y vuelve a intentarlo.",
        "pt-br": "não encontro a última resposta. Selecione um texto e tente novamente.",
        "fr": "je ne trouve pas la dernière réponse. Sélectionnez un texte et réessayez.",
        "de": "Die letzte Antwort wurde nicht gefunden. Text markieren und erneut versuchen.",
        "it": "non trovo l'ultima risposta. Seleziona un testo e riprova.",
        "ru": "не удаётся найти последний ответ. Выделите текст и повторите.",
        "zh-cn": "找不到上一条回答。请选中文本后重试。",
        "ja": "最後の回答が見つかりません。テキストを選択して再試行してください。",
    },
    "Codex has no chat insert API; the text was copied to the clipboard.": {
        "es": "Codex no permite insertar en su chat; texto copiado al portapapeles.",
        "pt-br": "O Codex não permite inserir no chat; texto copiado para a área de transferência.",
        "fr": "Codex n'accepte pas l'insertion dans son chat ; texte copié dans le presse-papiers.",
        "de": "Codex erlaubt kein Einfügen in den Chat; Text wurde kopiert.",
        "it": "Codex non consente di inserire nella chat; testo copiato negli appunti.",
        "ru": "Codex не позволяет вставлять в чат; текст скопирован в буфер обмена.",
        "zh-cn": "Codex 不支持插入聊天；文本已复制到剪贴板。",
        "ja": "Codex はチャットへの挿入に対応していません。テキストをコピーしました。",
    },
    "the dictation model (about 65 MB)": {
        "es": "el modelo de dictado (unos 65 MB)",
        "pt-br": "o modelo de ditado (cerca de 65 MB)",
        "fr": "le modèle de dictée (environ 65 Mo)",
        "de": "das Diktatmodell (etwa 65 MB)",
        "it": "il modello di dettatura (circa 65 MB)",
        "ru": "модель диктовки (около 65 МБ)",
        "zh-cn": "听写模型（约 65 MB）", "ja": "音声入力モデル（約 65 MB）",
    },
    "the Nemotron engine and model (about 750 MB)": {
        "es": "el motor y el modelo de Nemotron (unos 750 MB)",
        "pt-br": "o motor e o modelo Nemotron (cerca de 750 MB)",
        "fr": "le moteur et le modèle Nemotron (environ 750 Mo)",
        "de": "die Nemotron-Engine und das Modell (etwa 750 MB)",
        "it": "il motore e il modello Nemotron (circa 750 MB)",
        "ru": "движок и модель Nemotron (около 750 МБ)",
        "zh-cn": "Nemotron 引擎与模型（约 750 MB）", "ja": "Nemotron エンジンとモデル（約 750 MB）",
    },
    "{0} is missing. Download it now?": {
        "es": "Falta {0}. ¿Descargarlo ahora?",
        "pt-br": "Falta {0}. Deseja baixar agora?",
        "fr": "Il manque {0}. Télécharger maintenant ?",
        "de": "{0} fehlt. Jetzt herunterladen?",
        "it": "Manca {0}. Scaricarlo ora?",
        "ru": "Отсутствует {0}. Скачать сейчас?",
        "zh-cn": "缺少{0}。现在下载吗？", "ja": "{0}がありません。今すぐダウンロードしますか？",
    },
    "Download": {
        "es": "Descargar", "pt-br": "Baixar", "fr": "Télécharger", "de": "Herunterladen",
        "it": "Scarica", "ru": "Скачать", "zh-cn": "下载", "ja": "ダウンロード",
    },
    "Cancel": {
        "es": "Cancelar", "pt-br": "Cancelar", "fr": "Annuler", "de": "Abbrechen",
        "it": "Annulla", "ru": "Отмена", "zh-cn": "取消", "ja": "キャンセル",
    },
    "Settings": {
        "es": "Ajustes", "pt-br": "Configurações", "fr": "Paramètres", "de": "Einstellungen",
        "it": "Impostazioni", "ru": "Настройки", "zh-cn": "设置", "ja": "設定",
    },
    "Status": {
        "es": "Estado", "pt-br": "Status", "fr": "État", "de": "Status",
        "it": "Stato", "ru": "Состояние", "zh-cn": "状态", "ja": "状態",
    },
    "Language": {
        "es": "Idioma", "pt-br": "Idioma", "fr": "Langue", "de": "Sprache",
        "it": "Lingua", "ru": "Язык", "zh-cn": "语言", "ja": "言語",
    },
    "Speech engine": {
        "es": "Motor de voz", "pt-br": "Motor de voz", "fr": "Moteur vocal",
        "de": "Sprachausgabe", "it": "Motore vocale", "ru": "Движок речи",
        "zh-cn": "语音引擎", "ja": "音声エンジン",
    },
    "Voice": {
        "es": "Voz", "pt-br": "Voz", "fr": "Voix", "de": "Stimme",
        "it": "Voce", "ru": "Голос", "zh-cn": "声音", "ja": "音声",
    },
    "Rate": {
        "es": "Velocidad", "pt-br": "Velocidade", "fr": "Vitesse", "de": "Geschwindigkeit",
        "it": "Velocità", "ru": "Скорость", "zh-cn": "速度", "ja": "速度",
    },
    "Skip code blocks": {
        "es": "Saltar bloques de código", "pt-br": "Ignorar blocos de código",
        "fr": "Ignorer les blocs de code", "de": "Codeblöcke überspringen",
        "it": "Salta blocchi di codice", "ru": "Пропускать блоки кода",
        "zh-cn": "跳过代码块", "ja": "コードブロックをスキップ",
    },
    "Dictation engine": {
        "es": "Motor de dictado", "pt-br": "Motor de ditado", "fr": "Moteur de dictée",
        "de": "Diktat-Engine", "it": "Motore di dettatura", "ru": "Движок диктовки",
        "zh-cn": "听写引擎", "ja": "音声入力エンジン",
    },
    "Model": {
        "es": "Modelo", "pt-br": "Modelo", "fr": "Modèle", "de": "Modell",
        "it": "Modello", "ru": "Модель", "zh-cn": "模型", "ja": "モデル",
    },
    "Silence to stop (0 = manual)": {
        "es": "Silencio para cortar (0 = manual)",
        "pt-br": "Silêncio para parar (0 = manual)",
        "fr": "Silence pour arrêter (0 = manuel)",
        "de": "Stille bis Stopp (0 = manuell)",
        "it": "Silenzio per fermare (0 = manuale)",
        "ru": "Тишина для остановки (0 = вручную)",
        "zh-cn": "静音停止（0 = 手动）", "ja": "無音で停止（0 = 手動）",
    },
    "Maximum length": {
        "es": "Duración máxima", "pt-br": "Duração máxima", "fr": "Durée maximale",
        "de": "Maximale Dauer", "it": "Durata massima", "ru": "Максимальная длительность",
        "zh-cn": "最长时长", "ja": "最大の長さ",
    },
    "Insert into": {
        "es": "Insertar en", "pt-br": "Inserir em", "fr": "Insérer dans",
        "de": "Einfügen in", "it": "Inserisci in", "ru": "Вставить в",
        "zh-cn": "插入到", "ja": "挿入先",
    },
    "Copy to clipboard": {
        "es": "Copiar al portapapeles", "pt-br": "Copiar para a área de transferência",
        "fr": "Copier dans le presse-papiers", "de": "In die Zwischenablage kopieren",
        "it": "Copia negli appunti", "ru": "Копировать в буфер обмена",
        "zh-cn": "复制到剪贴板", "ja": "クリップボードにコピー",
    },
    "Save": {
        "es": "Guardar", "pt-br": "Salvar", "fr": "Enregistrer", "de": "Speichern",
        "it": "Salva", "ru": "Сохранить", "zh-cn": "保存", "ja": "保存",
    },
    "Reload": {
        "es": "Recargar", "pt-br": "Recarregar", "fr": "Recharger", "de": "Neu laden",
        "it": "Ricarica", "ru": "Обновить", "zh-cn": "重新加载", "ja": "再読み込み",
    },
    "Test voice": {
        "es": "Probar voz", "pt-br": "Testar voz", "fr": "Tester la voix",
        "de": "Stimme testen", "it": "Prova voce", "ru": "Проверить голос",
        "zh-cn": "测试语音", "ja": "音声をテスト",
    },
    "Install missing": {
        "es": "Instalar lo que falte", "pt-br": "Instalar o que falta",
        "fr": "Installer ce qui manque", "de": "Fehlendes installieren",
        "it": "Installa ciò che manca", "ru": "Установить недостающее",
        "zh-cn": "安装缺少的组件", "ja": "不足分をインストール",
    },
    "Open config.json": {
        "es": "Abrir config.json", "pt-br": "Abrir config.json", "fr": "Ouvrir config.json",
        "de": "config.json öffnen", "it": "Apri config.json", "ru": "Открыть config.json",
        "zh-cn": "打开 config.json", "ja": "config.json を開く",
    },
    "Saved": {
        "es": "Guardado", "pt-br": "Salvo", "fr": "Enregistré", "de": "Gespeichert",
        "it": "Salvato", "ru": "Сохранено", "zh-cn": "已保存", "ja": "保存しました",
    },
    "Speaking with the current settings…": {
        "es": "Hablando con la configuración actual…",
        "pt-br": "Falando com as configurações atuais…",
        "fr": "Lecture avec les réglages actuels…",
        "de": "Wiedergabe mit den aktuellen Einstellungen…",
        "it": "Riproduzione con le impostazioni attuali…",
        "ru": "Озвучивание с текущими настройками…",
        "zh-cn": "正在使用当前设置朗读…", "ja": "現在の設定で読み上げ中…",
    },
    "auto (piper when installed)": {
        "es": "auto (piper si está instalado)", "pt-br": "auto (piper se instalado)",
        "fr": "auto (piper si installé)", "de": "auto (piper, wenn installiert)",
        "it": "auto (piper se installato)", "ru": "авто (piper, если установлен)",
        "zh-cn": "自动（已安装则用 piper）", "ja": "自動（piper があれば使用）",
    },
    "piper (neural, local)": {
        "es": "piper (neural, local)", "pt-br": "piper (neural, local)",
        "fr": "piper (neural, local)", "de": "piper (neuronal, lokal)",
        "it": "piper (neurale, locale)", "ru": "piper (нейросетевой, локально)",
        "zh-cn": "piper（本地神经网络）", "ja": "piper（ローカル・ニューラル）",
    },
    "system voice": {
        "es": "voz del sistema", "pt-br": "voz do sistema", "fr": "voix du système",
        "de": "Systemstimme", "it": "voce di sistema", "ru": "системный голос",
        "zh-cn": "系统语音", "ja": "システム音声",
    },
    "whisper (small download)": {
        "es": "whisper (descarga pequeña)", "pt-br": "whisper (download pequeno)",
        "fr": "whisper (petit téléchargement)", "de": "whisper (kleiner Download)",
        "it": "whisper (download ridotto)", "ru": "whisper (небольшая загрузка)",
        "zh-cn": "whisper（下载较小）", "ja": "whisper（ダウンロード小）",
    },
    "nemotron (750 MB, native punctuation)": {
        "es": "nemotron (750 MB, puntuación nativa)",
        "pt-br": "nemotron (750 MB, pontuação nativa)",
        "fr": "nemotron (750 Mo, ponctuation native)",
        "de": "nemotron (750 MB, native Zeichensetzung)",
        "it": "nemotron (750 MB, punteggiatura nativa)",
        "ru": "nemotron (750 МБ, нативная пунктуация)",
        "zh-cn": "nemotron（750 MB，原生标点）", "ja": "nemotron（750 MB、ネイティブ句読点）",
    },
    "installed": {
        "es": "instalado", "pt-br": "instalado", "fr": "installé", "de": "installiert",
        "it": "installato", "ru": "установлено", "zh-cn": "已安装", "ja": "インストール済み",
    },
    "not downloaded": {
        "es": "no descargado", "pt-br": "não baixado", "fr": "non téléchargé",
        "de": "nicht heruntergeladen", "it": "non scaricato", "ru": "не загружено",
        "zh-cn": "未下载", "ja": "未ダウンロード",
    },
    "(default)": {
        "es": "(predeterminado)", "pt-br": "(padrão)", "fr": "(par défaut)", "de": "(Standard)",
        "it": "(predefinito)", "ru": "(по умолчанию)", "zh-cn": "(默认)", "ja": "(既定)",
    },
    "ok": {"es": "ok", "pt-br": "ok", "fr": "ok", "de": "ok", "it": "ok", "ru": "ок", "zh-cn": "正常", "ja": "正常"},
    "missing": {
        "es": "falta", "pt-br": "faltando", "fr": "manquant", "de": "fehlt",
        "it": "mancante", "ru": "отсутствует", "zh-cn": "缺失", "ja": "不足",
    },
}

MANIFEST = {
    "voiceAgent.dictate.title": ("Dictate", "Dictate"),
    "voiceAgent.read.title": ("Read last answer aloud", "Read last answer aloud"),
    "voiceAgent.stop.title": ("Stop speaking", "Stop speaking"),
    "voiceAgent.settings.title": ("Settings", "Settings"),
    "voiceAgent.insert.description": (
        "Where dictated text goes.",
        "Where dictated text goes.",
    ),
    "voiceAgent.agent.description": (
        "Agent whose chat the Read and Dictate buttons target.",
        "Agent whose chat the Read and Dictate buttons target.",
    ),
}

base = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "vscode")
l10n = os.path.join(base, "l10n")
os.makedirs(l10n, exist_ok=True)

# Base bundle: English keys map to themselves.
with open(os.path.join(l10n, "bundle.l10n.json"), "w", encoding="utf-8") as fh:
    json.dump({key: key for key in MESSAGES}, fh, ensure_ascii=False, indent=2)
    fh.write("\n")

for locale in LOCALES:
    bundle = {key: values.get(locale, key) for key, values in MESSAGES.items()}
    with open(os.path.join(l10n, f"bundle.l10n.{locale}.json"), "w", encoding="utf-8") as fh:
        json.dump(bundle, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

with open(os.path.join(base, "package.nls.json"), "w", encoding="utf-8") as fh:
    json.dump({key: value[0] for key, value in MANIFEST.items()}, fh, ensure_ascii=False, indent=2)
    fh.write("\n")

for locale in LOCALES:
    nls = {}
    for key, (english, _) in MANIFEST.items():
        # Titles reuse the translated message when available.
        nls[key] = MESSAGES.get(english, {}).get(locale, english)
    with open(os.path.join(base, f"package.nls.{locale}.json"), "w", encoding="utf-8") as fh:
        json.dump(nls, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

print("generated", len(MESSAGES), "messages and", len(MANIFEST), "manifest keys for", len(LOCALES), "locales")
