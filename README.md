# 🐉 Metin2 Web — WebRTC Odalı 3D Tarayıcı Oyunu (Firebase + GitHub Pages)

🌐 **Canlı Oyna (GitHub Pages):** https://said19605353gemini-cell.github.io/metin2-web/

Tamamen tarayıcıda çalışan, **Three.js 3D**, **Native WebRTC P2P odaları**, **Firebase Realtime Database** oda listesi/sinyalleşme/profil kaydı ve **GitHub Pages** otomatik yayınlama desteğine sahip Metin2 web oyunu.

## ✨ Özellikler
- **4 Sınıf & Gerçek Metin2 Modelleri:** Savaşçı, Ninja, Sura ve Şaman 3D modelleri, animasyonları (`wait`, `run`, `combo1`), yapılar (`house3`, `itemshop`, `tower`) ve arazi dokuları.
- **3 Krallık:** Shinsoo (Kırmızı), Chunjo (Sarı), Jinno (Mavi).
- **WebRTC Odalı Çok Oyunculu & Host Migration:**
  - Şifreli veya açık oda kurma, 6 haneli oda kodu ve tek tıkla davet linki (`?room=KOD`).
  - Firebase Realtime Database üzerinden sunucusuz WebRTC Offer/Answer/ICE sinyalleşme (`mt2_signaling/`).
  - Kurucu çıkarsa otomatik **Host Migration** ile odanın devam etmesi.
  - **Tek Oyunculu CH** modunda başlayıp istenildiğinde tek tıkla **Online WebRTC** odasına çevirme.
- **3 Harita & PvP Modları:** `1. Köy (Pyungmoo)`, `Seungryong Vadisi`, `Krallık Düello Arenası` • `Barış (PvM)`, `Krallık Savaşı`, `Serbest (PvP)`.
- **Metin Taşları, Boss, Envanter & Demirci (`+0..+9`):**
  - Hasar aldıkça koruyucu dalgaları çıkaran Savaş/Karanlık/Kıskançlık Metin Taşları.
  - Yang, Kırmızı/Mavi İksir ve Dolunay Kılıcı / Kırmızı Demir Pala / Siyah Çelik Zırh düşürme.
  - Demirci ile `+9`'a kadar basma ve `+4/+7` silah parlaması.

## 🎮 Kontroller
- `W A S D` / `Ok Tuşları` veya **Sol Tık**: Hareket / Hedef Seçme
- `Sağ Tık Sürükle` & `Fare Tekerleği`: Kamera Döndürme / Yakınlaştırma
- `Space`: Temel Saldırı
- `1 2 3 4`: Sınıf Becerileri (Skill)
- `5 6`: Kırmızı / Mavi İksir
- `Z` / `"`: Yakındaki Yang ve Eşyaları Topla
- `Tab`: En Yakın Hedefe Odaklan
- `C`: Statü Penceresi (VIT/INT/STR/DEX)
- `I`: Envanter & Demirci (+ Basma)
- `ESC`: Oda Oyuncuları & PvP Yönetimi
- `Enter`: Oda Sohbeti

## 🚀 GitHub Pages Yayını
1. Bu klasörü yeni bir GitHub reposuna gönderin (`git push origin main`).
2. GitHub repo ayarlarından **Settings > Pages > Source: GitHub Actions** seçin.
3. `.github/workflows/deploy.yml` otomatik olarak `npm run build` alıp `dist/` çıktısını GitHub Pages'te yayınlayacaktır.

## 🔧 Yerel Çalıştırma
```bash
npm install
npm run dev
npm run build
```
