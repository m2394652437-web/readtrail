# ReadTrail 英汉词典

词条来自 [ECDICT](https://github.com/skywind3000/ECDICT)，遵循同目录 MIT LICENSE。原始 ecdict.csv 的 SHA-256 为 `d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc`。

在项目根目录运行 `python3 vendor/ecdict/build.py < ecdict.csv > vendor/ecdict/words.tsv` 可重建词表。保留单词、音标和中文释义，按小写英文键排序。原词典使用传统音标，部分词条缺音标。

桌面端点击「Google 朗读」后，通过 curl 将单个英文词发送到 Google 翻译网页的语音接口。此接口可能变更或限流。音频通过 FFmpeg 解码，使用 pw-play 或 ffplay 播放，缓存在用户缓存目录的 readtrail/google-en 下。未缓存的单词需要联网，失败时可重试。

音标仍取自词典，缺失时用 eSpeak NG 本地推算。音标仅供参考，Google 对多音词的读法可能不同。
