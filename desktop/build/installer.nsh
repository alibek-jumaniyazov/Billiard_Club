; Billiard Club o'rnatgichi uchun qo'shimchalar. electron-builder bu faylni o'zi
; ulaydi (build/installer.nsh). Maqsad: dastur ichida «Yangilash» bosilganda
; yangilanish hech qanday qo'shimcha bosishsiz tugashi va dastur O'ZI qayta
; ochilishi — qaysi Windows hisobida ishlayotganidan qat'i nazar.

; 1) KIM UCHUN O'RNATISH. Dastur joriy Windows foydalanuvchisiga o'rnatiladi
;    (%LOCALAPPDATA%\Programs): administrator paroli kerak emas, yangilanish esa
;    oddiy (administrator bo'lmagan) Windows hisobida ham o'zi o'rnatiladi.
;    «Kim uchun o'rnatish» sahifasi chiqmaydi — yangilanishda ham (aks holda eski
;    dastur ishga tushirgan yangilanish shu sahifada «Keyingi» ni kutib qolardi).
;    Kompyuterda avvaldan «barcha foydalanuvchilar uchun» o'rnatilgan dastur
;    bo'lsa, o'sha o'rnatish saqlanadi: yangilanish uni yangilaydi (Windows
;    administrator ruxsatini so'raydi), qo'lda qayta o'rnatishda esa tanlov
;    sahifasi avvalgidek chiqadi.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} $hasPerMachineInstallation == "1"
      ${if} $hasPerUserInstallation != "1"
      ${andIf} ${isUpdated}
        StrCpy $isForceMachineInstall "1"
      ${endif}
    ${else}
      StrCpy $isForceCurrentInstall "1"
    ${endif}
  !endif
!macroend

; 2) YANGILANISH OXIRI. Dastur ichidan yangilanganda (--updated) «Tugatish»
;    sahifasi ko'rsatilmaydi: dastur o'zi qayta ochiladi (--force-run) va o'rnatgich
;    o'zi yopiladi. Oddiy o'rnatishda sahifa avvalgidek («ishga tushirish»
;    belgisi bilan). Jim (/S) yangilanishda sahifalar umuman chiqmaydi — u yerda
;    dasturni electron-builder'ning o'zi ochadi.
!macro customFinishPage
  Function bcStartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function bcFinishPagePre
    ${if} ${isUpdated}
      ${if} ${isForceRun}
        Call bcStartApp
      ${endif}
      Abort
    ${endif}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE bcFinishPagePre
  !ifndef HIDE_RUN_AFTER_FINISH
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "bcStartApp"
  !endif
  !insertmacro MUI_PAGE_FINISH
!macroend
