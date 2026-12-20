import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { TOKENS } from '../../theme/tokens';

interface PageTransitionProps {
  children: ReactNode;
}

/**
 * Sahifa kirish animatsiyasi — iOS kabi prujinali ko'tarilish + fade.
 * prefers-reduced-motion yoqilgan bo'lsa animatsiyasiz render qiladi.
 *
 * ```tsx
 * <PageTransition>
 *   <PageHeader ... />
 *   ...
 * </PageTransition>
 * ```
 */
const PageTransition = ({ children }: PageTransitionProps) => {
  const reduceMotion = useReducedMotion();

  if (reduceMotion) return <>{children}</>;

  return (
    <motion.div
      initial={{ opacity: 0, y: 14, scale: 0.992 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{
        y: { type: 'spring', stiffness: 380, damping: 32, mass: 0.9 },
        scale: { type: 'spring', stiffness: 380, damping: 32, mass: 0.9 },
        opacity: { duration: TOKENS.motion.duration.base, ease: TOKENS.motion.easing.out },
      }}
    >
      {children}
    </motion.div>
  );
};

export default PageTransition;
