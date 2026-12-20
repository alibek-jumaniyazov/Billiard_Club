import { Button, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNewYear } from '../../context/NewYearContext';

/** Qor parchasi ikonka (antd'da yo'q) — joriy rang bilan chiziladi */
export const SnowflakeIcon = () => (
  <span className="anticon" role="img" aria-hidden="true">
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7" />
      <path d="M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5" />
      <path d="M3.6 10.2L6.9 9.3 6 6M20.4 13.8l-3.3.9.9 3.3M3.6 13.8l3.3.9-.9 3.3M20.4 10.2l-3.3-.9.9-3.3" />
    </svg>
  </span>
);

/**
 * Sarlavhadagi qorni yoqish/o'chirish tugmasi — kun/tun tugmasi yonida.
 * Faqat superadmin Yangi yil bezagini yoqqan bo'lsa ko'rinadi.
 */
const SnowToggle = ({ className }: { className?: string }) => {
  const { t } = useTranslation();
  const { decorAllowed, snowOn, toggleSnow } = useNewYear();
  if (!decorAllowed) return null;
  const label = t(snowOn ? 'newYear.snowOff' : 'newYear.snowOn');
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        shape="circle"
        className={[className, 'nyear-snow-toggle', snowOn ? 'is-on' : ''].filter(Boolean).join(' ')}
        aria-label={label}
        aria-pressed={snowOn}
        icon={<SnowflakeIcon />}
        onClick={toggleSnow}
      />
    </Tooltip>
  );
};

export default SnowToggle;
