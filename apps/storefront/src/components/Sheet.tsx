// Bottom sheet: follows the finger 1:1 from the grab bar, resists past the top (rubber-band),
// and a flick down closes it based on where the throw would land, not just where it was let go.
import { motion, useDragControls } from 'motion/react';
import { useEffect, useRef, type ReactNode } from 'react';
import { project, quick, sheet } from '../lib/motion';

type Props = { title: string; onClose: () => void; aside?: ReactNode; children: ReactNode; label?: string };

export function Sheet({ title, onClose, aside, children, label }: Props) {
  const controls = useDragControls();
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    addEventListener('keydown', key);
    document.body.style.overflow = 'hidden'; // the page behind shouldn't scroll
    return () => { removeEventListener('keydown', key); document.body.style.overflow = ''; };
  }, []);

  return (
    <>
      <motion.div className="scrim" style={{ zIndex: 40 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={quick} onClick={onClose} />
      <motion.section
        ref={ref} className="sheet" role="dialog" aria-modal="true" aria-label={label ?? title}
        initial={{ y: '110%' }} animate={{ y: 0 }} exit={{ y: '110%' }} transition={sheet}
        drag="y" dragListener={false} dragControls={controls} dragMomentum={false}
        dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0.05, bottom: 0.95 }}
        onDragEnd={(_, info) => {
          const height = ref.current?.offsetHeight ?? 600;
          if (info.offset.y + project(info.velocity.y) > height * 0.38) onClose();
        }}
      >
        <div className="grab" onPointerDown={e => controls.start(e)}>
          <div className="grab-row">
            <h2 className="sheet-title">{title}</h2>
            {aside}
          </div>
        </div>
        <div className="sheet-body">{children}</div>
      </motion.section>
    </>
  );
}
