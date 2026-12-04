import { SIGN_IN_URL } from '../auth'

// Shown on the Predictions tab when nobody is signed in: predictions then belong to this browser only
function GuestNote() {
  return (
    <p className="guest-note">
      Predictions are saved in this browser only. <a href={SIGN_IN_URL}>Sign in with Steam</a> to keep them on any
      device.
    </p>
  )
}

export default GuestNote
