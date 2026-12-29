import { Download, WifiOff, X } from 'lucide-react';
import React, { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  isArabic: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ isArabic }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return (
      <p className="text-xs text-slate-400">
        {isArabic ? 'التطبيق متثبت بالفعل على جهازك.' : 'App is already installed on this device.'}
      </p>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-cyan-400 text-black font-semibold text-sm hover:bg-cyan-300 active:scale-[0.99] transition whitespace-nowrap"
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{isArabic ? 'تثبيت HIMAZZ على جهازك' : 'Install HIMAZZ App'}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 text-white font-medium text-sm hover:bg-white/10 transition whitespace-nowrap"
        >
          <Download className="w-4 h-4 shrink-0 text-cyan-400" />
          <span>{isArabic ? 'إضافة للشاشة الرئيسية (iOS)' : 'Add to Home Screen (iOS)'}</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
            <div className="w-full max-w-sm rounded-2xl bg-[#0c1018] border border-white/15 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-white">
                  {isArabic ? 'التثبيت على iPhone / iPad' : 'Install on iPhone / iPad'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label={isArabic ? 'إغلاق' : 'Close'}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-slate-300 hover:bg-white/10"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-sm text-slate-300 leading-relaxed">
                {isArabic
                  ? '1. اضغط على زر المشاركة (Share) في شريط Safari.\n2. انزل لتحت واختر "إضافة إلى الشاشة الرئيسية".'
                  : '1. Tap the Share button in Safari.\n2. Scroll down and tap "Add to Home Screen".'}
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full min-h-[44px] rounded-xl bg-white/10 text-white text-sm font-medium hover:bg-white/15 transition"
              >
                {isArabic ? 'تمام' : 'Done'}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <p className="text-xs text-slate-400 leading-relaxed">
      {isArabic
        ? 'من قائمة Chrome على أندرويد تقدر تختار "تثبيت التطبيق" أو "الإضافة للشاشة الرئيسية".'
        : 'In Chrome on Android, open the menu and tap "Install app" or "Add to Home screen".'}
    </p>
  );
};

export const OfflineIndicator: React.FC<{ isArabic: boolean }> = ({ isArabic }) => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed top-14 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-xl bg-[#1a1308] border border-amber-500/40 px-3.5 py-2 text-xs font-medium text-amber-200 whitespace-nowrap"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0 text-amber-400" />
      <span>
        {isArabic ? 'أنت غير متصل بالإنترنت حالياً' : 'Offline mode — no internet connection'}
      </span>
    </div>
  );
};
