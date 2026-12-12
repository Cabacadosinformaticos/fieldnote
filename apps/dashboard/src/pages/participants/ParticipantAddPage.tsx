// Routed modal wrapper for /estudos/:studyId/participantes/adicionar.
// Renders ParticipantsPage behind AddParticipantModal so closing returns cleanly to the roster.
import { useParams } from 'react-router-dom'
import '../../styles/participants.css'
import AddParticipantModal from '../../components/participants/AddParticipantModal'
import ParticipantsPage from './ParticipantsPage'

// Mounts the participant roster alongside the add-participant modal.
export default function ParticipantAddPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()

  return (
    <>
      <ParticipantsPage />
      <AddParticipantModal studyId={studyId} />
    </>
  )
}
