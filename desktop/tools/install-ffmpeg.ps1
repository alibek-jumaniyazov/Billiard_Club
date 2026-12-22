<#
  Billiard Club — FFmpeg ni avtomatik o'rnatish (kameralar uchun).

  Dastur bu skriptni «Kameralar» sahifasidagi «Avtomatik o'rnatish» tugmasi bosilganda
  alohida terminal oynasida ishga tushiradi (desktop/ffmpeg-install.js). winget FFmpeg ni
  (Gyan.FFmpeg.Essentials) shu foydalanuvchi papkasiga o'rnatadi — administrator huquqi
  kerak emas. Oyna yopilgach dastur FFmpeg ni o'zi topadi.

  Faqat winget katalogi ishlatiladi (--source winget): Microsoft Store manbasi ba'zi
  kompyuterlarda «0x8a150044» xatosini beradi, FFmpeg esa u yerda yo'q.

  Fayl UTF-8 (BOM bilan) saqlanadi — Windows PowerShell 5.1 o'zbekcha va ruscha matnni
  to'g'ri o'qishi uchun.
#>
param(
  [string]$Lang = 'uz'
)

$ErrorActionPreference = 'Continue'
if ($Lang -ne 'ru') { $Lang = 'uz' }

$messages = @{
  uz = @{
    title    = "Billiard Club: kameralar uchun FFmpeg o'rnatilmoqda"
    wait     = "Internet tezligiga qarab 1-10 daqiqa davom etadi. Oynani yopmang."
    noWinget = "Bu kompyuterda winget yo'q (Windows'dagi «App Installer» dasturi)."
    manual   = "Qo'lda: ffmpeg.org -> Download -> Windows -> gyan.dev saytidan «ffmpeg-release-essentials.zip» ni yuklab oling, arxivni oching va dasturda «ffmpeg.exe ni tanlash» orqali bin\ffmpeg.exe faylini ko'rsating."
    done     = "Tayyor: FFmpeg o'rnatildi. Oyna o'zi yopiladi, dastur FFmpeg ni o'zi topadi."
    already  = "FFmpeg bu kompyuterda allaqachon o'rnatilgan. Oyna o'zi yopiladi."
    failed   = "O'rnatish yakunlanmadi (kod {0}). Sababi yuqorida yozilgan."
    close    = "Oynani yopish uchun Enter ni bosing"
  }
  ru = @{
    title    = "Billiard Club: установка FFmpeg для камер"
    wait     = "Займёт 1-10 минут в зависимости от скорости интернета. Не закрывайте окно."
    noWinget = "На этом компьютере нет winget (программа Windows «Установщик приложений»)."
    manual   = "Вручную: скачайте «ffmpeg-release-essentials.zip» (ffmpeg.org -> Download -> Windows -> gyan.dev), распакуйте и в программе через «Выбрать ffmpeg.exe» укажите файл bin\ffmpeg.exe."
    done     = "Готово: FFmpeg установлен. Окно закроется само, программа найдёт FFmpeg автоматически."
    already  = "FFmpeg уже установлен на этом компьютере. Окно закроется само."
    failed   = "Установка не завершена (код {0}). Причина указана выше."
    close    = "Нажмите Enter, чтобы закрыть окно"
  }
}
$t = $messages[$Lang]

# winget: paket allaqachon o'rnatilgan / yangilanish yo'q (0x8A15002B, 0x8A150061)
$alreadyInstalled = @(-1978335189, -1978335135)
$wingetArgs = @('install', '-e', '--id', 'Gyan.FFmpeg.Essentials', '--source', 'winget',
  '--accept-source-agreements', '--accept-package-agreements')

function Write-Line([string]$Text, [string]$Color = 'Gray') {
  Write-Host ('  ' + $Text) -ForegroundColor $Color
}

function Wait-Close {
  Write-Host ''
  try { [void](Read-Host ('  ' + $t.close)) } catch { Start-Sleep -Seconds 60 }
}

try { $Host.UI.RawUI.WindowTitle = 'Billiard Club - FFmpeg' } catch { }

Write-Host ''
Write-Line $t.title 'Cyan'
Write-Line $t.wait
Write-Host ''

$winget = Get-Command winget -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $winget) {
  Write-Line $t.noWinget 'Red'
  Write-Line $t.manual 'Yellow'
  Wait-Close
  exit 9009
}

Write-Line ('> winget ' + ($wingetArgs -join ' ')) 'DarkGray'
Write-Host ''
$code = 1
try {
  & $winget.Path @wingetArgs
  $code = $LASTEXITCODE
} catch {
  Write-Line $_.Exception.Message 'Red'
}
if ($null -eq $code) { $code = 1 }
Write-Host ''

if ($code -eq 0) {
  Write-Line $t.done 'Green'
  Start-Sleep -Seconds 3
} elseif ($alreadyInstalled -contains $code) {
  Write-Line $t.already 'Green'
  Start-Sleep -Seconds 3
} else {
  Write-Line ($t.failed -f ('0x{0:X8}' -f $code)) 'Yellow'
  Write-Line $t.manual
  Wait-Close
}
exit $code
