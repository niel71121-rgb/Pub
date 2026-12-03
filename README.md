# SERENIA

## Menjalankan server bersama

Pasang Node.js lalu jalankan dari folder proyek:

```powershell
npm start
```

Server berjalan pada port `3000` (atau nilai `PORT` jika diatur). Semua guru, bendahara, dan siswa harus membuka alamat server yang sama. Untuk perangkat lain di jaringan lokal, gunakan alamat IP komputer server, misalnya `http://192.168.1.20:3000`. Izinkan koneksi masuk pada firewall jika diperlukan.

Tugas dan transaksi disimpan bersama di `serenia_data.json`. File ini dibuat otomatis dan dikecualikan dari Git. Buat cadangannya secara berkala. Data lama dari penyimpanan browser diimpor saat staf pertama kali masuk apabila server belum memiliki data.

## Hak akses

- Guru: mengelola tugas dan kas.
- Bendahara: melihat tugas serta mengelola kas.
- Siswa: melihat tugas dan saldo kas saja.

Akun demo bawaan: `guru / guru123`, `bendahara / kas123`, dan `murid / murid123`. Sebelum server digunakan bersama, atur kata sandi khusus lewat environment variable, misalnya:

```powershell
$env:SERENIA_GURU_PASSWORD = "kata-sandi-guru-yang-kuat"
$env:SERENIA_BENDAHARA_PASSWORD = "kata-sandi-bendahara-yang-kuat"
$env:SERENIA_MURID_PASSWORD = "kata-sandi-siswa-yang-kuat"
npm start
```

Untuk akses internet publik, tempatkan server di hosting yang tepercaya dan gunakan HTTPS melalui reverse proxy. Jangan mengekspos server dengan akun demo bawaan.
