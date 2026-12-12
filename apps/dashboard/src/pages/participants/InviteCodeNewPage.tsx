// Routed modal wrapper for /estudos/:studyId/participantes/codigos/novo.
// Renders InviteCodesPage underneath so the modal sits over the live codes list.
import { useParams } from 'react-router-dom'
import '../../styles/participants.css'
import NewCodeModal from '../../components/participants/NewCodeModal'
import InviteCodesPage from './InviteCodesPage'

// Mounts the invite-codes page together with the "new poster code" modal.
export default function InviteCodeNewPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()

  return (
    <>
      <InviteCodesPage />
      <NewCodeModal studyId={studyId} />
    </>
  )
}
