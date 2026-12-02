import { redirect } from 'next/navigation';

/** The erasure log moved under People (People › Data requests); old links land there. */
export default function OwnerGdprMoved() {
  redirect('/owner/employees/data-requests');
}
