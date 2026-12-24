import type { LucideIcon } from 'lucide-react'
import './PageHeader.css'

interface PageHeaderProps {
  icon: LucideIcon
  title: string
  subtitle?: string
  children?: React.ReactNode
  /** One slim row (no subtitle line, less padding), for views whose content needs the height. */
  compact?: boolean
}

export default function PageHeader({ icon: Icon, title, subtitle, children, compact }: PageHeaderProps) {
  return (
    <div className={compact ? 'page-header page-header-compact' : 'page-header'}>
      <div className="page-header-left">
        <Icon size={20} className="page-header-icon" />
        <div>
          <h2>{title}</h2>
          {subtitle && !compact && <p>{subtitle}</p>}
        </div>
      </div>
      {children && <div className="page-header-right">{children}</div>}
    </div>
  )
}
