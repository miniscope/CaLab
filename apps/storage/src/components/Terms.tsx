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
        <strong>Use.</strong> Shared data is used only inside the CaLab team, to develop and test
        the CaLab tools. It is never published or shared with anyone outside CaLab.
      </li>
      <li>
        <strong>You confirm</strong> that you are authorized to share the data and that the animal
        work was done under an approved animal protocol.
      </li>
      <li>
        <strong>Credit.</strong> Each share carries your name and your lab, so the CaLab team can
        credit you.
      </li>
      <li>
        <strong>Labs.</strong> Anyone signed in can create a lab and becomes its manager. Only the
        manager adds members, by email. There is no public list of labs and no way to join one by
        yourself.
      </li>
    </ul>
  );
}
