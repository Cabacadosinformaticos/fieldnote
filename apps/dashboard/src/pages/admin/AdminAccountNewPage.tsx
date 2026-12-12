// Route wrapper for `/admin/contas/nova` that opens the new-account dialog on mount.
import AdminAccountsPage from './AdminAccountsPage'

// Renders the shared admin accounts page with the creation modal pre-opened.
export default function AdminAccountNewPage() {
  return <AdminAccountsPage newAccountOpen />
}
