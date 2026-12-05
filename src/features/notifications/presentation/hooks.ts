import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {notificationsRemote, type NotificationPrefs} from '@features/notifications/data/notifications.remote';

const KEY = ['notification-prefs'];

/** This person's notification preferences (server), and saving a change. */
export function useNotificationPrefs() {
  const qc = useQueryClient();
  const query = useQuery({queryKey: KEY, queryFn: notificationsRemote.prefs});
  const save = useMutation({
    mutationFn: notificationsRemote.savePrefs,
    onSuccess: (prefs: NotificationPrefs) => qc.setQueryData(KEY, prefs),
  });
  return {prefs: query.data, query, save};
}
