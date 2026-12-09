import type { JSX } from 'solid-js';

/** Who sees a share, where it is kept, and what the sharer confirms. */
export function Terms(): JSX.Element {
  return (
    <ul class="storage-list" data-testid="terms">
      <li>
        <strong>Who sees it.</strong> You, the members of the lab you share into, and the CaLab
        team. Nobody else. Nothing is published.
      </li>
      <li>
        <strong>Where it is kept.</strong> In CaLab's own Cloudflare R2 storage. After review, the
        CaLab team also keeps a copy on the lab server.
      </li>
      <li>
        <strong>Deleting.</strong> You can delete your shares at any time, and a lab manager can
        delete the lab's shares. The files are then removed from storage and from the backup.
      </li>
      <li>
        <strong>Use.</strong> The CaLab team uses a share to develop and benchmark the CaLab tools
        only if you allow it in the form (off unless you tick it).
      </li>
      <li>
        <strong>You confirm</strong> that you may share the data and that it was recorded under an
        approved animal protocol.
      </li>
      <li>
        <strong>Labs.</strong> Anyone signed in can create a lab and becomes its manager. Only the
        manager adds members, by email. There is no public list of labs and no way to join one by
        yourself.
      </li>
    </ul>
  );
}
