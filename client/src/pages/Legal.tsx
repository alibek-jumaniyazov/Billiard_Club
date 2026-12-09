import { Fragment, useEffect } from 'react';
import { Button, Segmented } from 'antd';
import { ArrowLeftOutlined, MailOutlined, SendOutlined } from '@ant-design/icons';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BrandLogo, PageTransition, ThemeToggle } from '../components/ui';
import { useAppSettings } from '../context/AppSettingsContext';
import { useAuth } from '../context/AuthContext';
import { useDocumentHead } from '../hooks/useDocumentHead';
import {
  LEGAL_DOCS,
  LEGAL_PATH,
  legalDateLabel,
  parseInline,
  type LegalDocKey,
  type LegalSection,
} from '../legal/content';
import { CONTACT } from '../seo/site';
import '../styles/legal.css';

/** **qalin** va [havola](manzil): ichki manzil SPA ichida ochiladi, tashqisi — alohida */
const Rich = ({ source }: { source: string }) => (
  <>
    {parseInline(source).map((part, index) => {
      if (part.kind === 'bold') return <strong key={index}>{part.text}</strong>;
      if (part.kind === 'text') return <Fragment key={index}>{part.text}</Fragment>;
      if (part.href.startsWith('/')) {
        return (
          <Link key={index} to={part.href}>
            {part.text}
          </Link>
        );
      }
      const external = part.href.startsWith('http');
      return (
        <a
          key={index}
          href={part.href}
          target={external ? '_blank' : undefined}
          rel={external ? 'noopener noreferrer' : undefined}
        >
          {part.text}
        </a>
      );
    })}
  </>
);

const Section = ({ section }: { section: LegalSection }) => (
  <section id={section.id} className="legal-section">
    <h2>{section.title}</h2>
    {section.paragraphs?.map((text, i) => (
      <p key={`p${i}`}>
        <Rich source={text} />
      </p>
    ))}
    {section.items && (
      <ul>
        {section.items.map((text, i) => (
          <li key={i}>
            <Rich source={text} />
          </li>
        ))}
      </ul>
    )}
    {section.steps && (
      <ol>
        {section.steps.map((text, i) => (
          <li key={i}>
            <Rich source={text} />
          </li>
        ))}
      </ol>
    )}
    {section.after?.map((text, i) => (
      <p key={`a${i}`}>
        <Rich source={text} />
      </p>
    ))}
  </section>
);

/**
 * HUQUQIY SAHIFALAR — /privacy/ (maxfiylik siyosati) va /account-deletion/
 * (hisobni o'chirish). Google Play talabi: ikkalasi ham kirishsiz ochiladi
 * (Play Console'ga shu manzillar yoziladi) va ilova ichidan ham topiladi
 * (kirish sahifasi, Profil → "Maxfiylik va hisob").
 *
 * Matn: src/legal/content.ts — build paytida xuddi shu matndan statik HTML
 * ham yig'iladi (vite-plugin-seo.ts), JavaScript'siz ochganda ham to'liq ko'rinadi.
 */
const Legal = ({ doc }: { doc: LegalDocKey }) => {
  const { t } = useTranslation();
  const { lang, setLang } = useAppSettings();
  const { user, club } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const docLang = lang === 'ru' ? 'ru' : 'uz';
  const content = LEGAL_DOCS[doc][docLang];
  const other: LegalDocKey = doc === 'privacy' ? 'deletion' : 'privacy';

  useDocumentHead(
    doc === 'privacy' ? 'legal.privacyMetaTitle' : 'legal.deletionMetaTitle',
    doc === 'privacy' ? 'legal.privacyMetaDesc' : 'legal.deletionMetaDesc',
  );

  // Hujjat almashganda boshidan ochiladi; #bo'lim bo'lsa — o'sha bo'limga
  useEffect(() => {
    const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [doc, location.hash]);

  // Ilova ichidan kelgan bo'lsa — orqaga; havola orqali to'g'ridan-to'g'ri ochilgan bo'lsa — bosh sahifa
  const cameFromApp = location.key !== 'default';

  // Tayyor so'rov shabloni: kirgan klub egasi uchun klub nomi va login o'zi yoziladi
  const mailHref =
    `mailto:${CONTACT.email}?subject=${encodeURIComponent(t('legal.mailSubject'))}` +
    `&body=${encodeURIComponent(t('legal.mailBody', { club: club?.name ?? '', login: user?.username ?? '' }))}`;

  return (
    <PageTransition>
      <div className="legal-page">
        <div className="legal-wrap">
          <header className="legal-header">
            <Link to="/" aria-label="Billiard Club">
              <BrandLogo size={34} withWordmark />
            </Link>
            <div className="legal-header__actions">
              <Segmented
                size="small"
                aria-label="Til / Язык"
                value={docLang}
                onChange={(value) => setLang(value as 'uz' | 'ru')}
                options={[
                  { label: "O'z", value: 'uz' },
                  { label: 'Ру', value: 'ru' },
                ]}
              />
              <ThemeToggle />
              {cameFromApp ? (
                <button type="button" className="legal-header__back" onClick={() => navigate(-1)}>
                  <ArrowLeftOutlined aria-hidden /> {t('legal.back')}
                </button>
              ) : (
                <Link to="/" className="legal-header__back">
                  {t('legal.backHome')}
                </Link>
              )}
            </div>
          </header>

          <article className="legal-doc" lang={docLang}>
            <header className="legal-doc__head">
              <h1>{content.title}</h1>
              <p className="legal-doc__updated">{t('legal.updated', { date: legalDateLabel(docLang) })}</p>
            </header>
            {content.intro.map((text, i) => (
              <p key={i} className="legal-doc__intro">
                <Rich source={text} />
              </p>
            ))}
            {content.sections.map((section) => (
              <Fragment key={section.id}>
                <Section section={section} />
                {doc === 'deletion' && section.id === 'how' && (
                  <div className="legal-request" role="group" aria-label={t('legal.requestTitle')}>
                    <Button type="primary" size="large" icon={<MailOutlined />} href={mailHref}>
                      {t('legal.requestEmail')}
                    </Button>
                    <Button
                      size="large"
                      icon={<SendOutlined />}
                      href={CONTACT.telegram}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('legal.requestTelegram')}
                    </Button>
                  </div>
                )}
              </Fragment>
            ))}
          </article>

          <footer className="legal-foot">
            <Link to={LEGAL_PATH[other]}>
              {t(other === 'privacy' ? 'legal.privacyLink' : 'legal.deletionLink')}
            </Link>
            <span aria-hidden>·</span>
            <span>© {new Date().getFullYear()} Billiard Club</span>
          </footer>
        </div>
      </div>
    </PageTransition>
  );
};

export default Legal;
