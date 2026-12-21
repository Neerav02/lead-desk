// Who can see which leads.
//   admin   - every lead
//   manager - every lead in their own team
//   member  - leads in their team that are assigned to them or unassigned
// The clause is written against the `leads` table, so it can be dropped into any
// query that joins leads, and it has to be used for writes as well as reads.
export function leadScope(user) {
  if (user.role === 'admin') return { where: '1 = 1', params: [] };
  if (user.role === 'manager') return { where: 'leads.team = ?', params: [user.team] };
  return {
    where: 'leads.team = ? AND (leads.owner_id = ? OR leads.owner_id IS NULL)',
    params: [user.team, user.id],
  };
}
