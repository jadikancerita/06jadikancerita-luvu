# AUDIO SOP v2.0 — VO Utuh + Cinema BGM Lokal + Smart EQ
Status: AKTIF (Menggantikan aturan audio CC0 per-panel v1.2)
Visibilitas repo: PUBLIK (0 file audio berlisensi non-CC0 di repo GitHub)

## Aturan Tetap
1. 1 episode = 1 file VO Utuh (WAV/MP3 dari Google AI Studio VO Generator).
   SFX kartun/dialog ("KLIK", "DUK", "KLOTAK") dibacakan langsung di VO.
2. Sinkronisasi panel via Auto-Split Jeda (silence detection) atau Tap-Sync di Tab Putar.
3. BGM/SFX Cinema (Mixkit / Incompetech) disimpan LOKAL di browser/HP (IndexedDB),
   DILARANG di-commit ke repo publik.
4. Dilarang memakai sintesis suara (createOscillator / createBufferSource noise).
   Web Audio API hanya dipakai untuk pemrosesan sinyal (Smart EQ, Kompresor, Ducking).

## Preset Smart EQ (Bisa Dipakai Ulang Sesuai Suasana)
- VO: High-Pass 80Hz + Presence +2.5dB @ 3.2kHz + Kompresor (-18dB, 3.5:1)
- dramatic (Dramatis / Trailer): HP 110Hz, Mud -5dB@320Hz, Pocket -4dB@2.5kHz, Solo 0.28 -> Duck 0.08 (-10.9dB)
- comedy (Komedi / Sneaky): HP 130Hz, Mud -4dB@320Hz, Pocket -4.5dB@2.5kHz, Solo 0.24 -> Duck 0.075 (-10.1dB)
- tension (Tegang / Misi): HP 95Hz, Mud -5.5dB@320Hz, Pocket -4.5dB@2.5kHz, Solo 0.30 -> Duck 0.07 (-12.6dB)
- Blackout Cut: saat lighting=='gelap', gain BGM otomatis diputus ke 0.0001 (25ms).
