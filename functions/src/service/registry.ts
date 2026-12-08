import { ServiceTask } from "./types";
import { blachyAnnounceTask, blachyDailyTask, blachyNominacjaMailTask, blachyRequestAcceptanceTask } from "./tasks/blachyProcedura";
import { onUserRegisteredWelcomeTask } from "./tasks/onUserRegisteredWelcome";
import { godzinkiSyncFromSheetTask, godzinkiWriteToSheetTask } from "./tasks/godzinkiSyncFromSheet";
import { godzinkiImportTransitionFromSheetTask } from "./tasks/godzinkiImportTransitionFromSheet";
import { godzinkiMergeHistoricalUserTask } from "./tasks/godzinkiMergeHistoricalUser";
import { reconcileOpeningBalanceTask } from "./tasks/reconcileOpeningBalance";
import { eventsSyncFromSheetTask, eventsWriteToSheetTask } from "./tasks/eventsSyncFromSheet";
import { eventsSyncCalendarTask } from "./tasks/eventsSyncCalendar";
import { basenNotifySessionCancelledTask } from "./tasks/basenNotifySessionCancelled";
import { basenNotifySessionConfirmedTask } from "./tasks/basenNotifySessionConfirmed";
import { basenGrantInstructorRewardsTask } from "./tasks/basenGrantInstructorRewards";
import { basenDecideSessionsTask } from "./tasks/basenDecideSessions";
import { basenNotifyWaitlistPromotedTask } from "./tasks/basenNotifyWaitlistPromoted";
import { basenNotifyOrderTask } from "./tasks/basenNotifyOrder";
import { duesDailyTask, duesNotifyOrderTask, duesNotifySuspensionRequestTask, duesSendReminderTask, duesWriteBackTask } from "./tasks/duesTasks";
import { gearPrivateStorageTask } from "./tasks/gearPrivateStorage";
import { godzinkiMonthlyBalanceReviewTask } from "./tasks/godzinkiMonthlyBalanceReview";
import { godzinkiArchiveSheetRowsTask } from "./tasks/godzinkiArchiveSheetRows";
import { usersSyncRolesFromSheetTask } from "./tasks/usersSyncRolesFromSheet";
import { membersSyncToSheetTask } from "./tasks/membersSyncToSheet";
import { membersUpdateProfileInSheetTask } from "./tasks/membersUpdateProfileInSheet";
import { usersNotifyMinorMemberTask } from "./tasks/usersNotifyMinorMember";
import { kmRebuildUserStatsTask } from "./tasks/kmRebuildUserStats";
import { kmRebuildRankingsTask } from "./tasks/kmRebuildRankings";
import { kmMergeHistoricalUserTask } from "./tasks/kmMergeHistoricalUser";
import { kmRebuildMapDataTask } from "./tasks/kmRebuildMapData";
import { kmRebuildArchiveStatsTask } from "./tasks/kmRebuildArchiveStats";
import { kursSyncFromSheetTask } from "./tasks/kursSyncFromSheet";
import { listaEnforcePostingPolicyTask } from "./tasks/listaEnforcePostingPolicy";
import { usersSyncFunctionRolesFromSetupTask } from "./tasks/usersSyncFunctionRolesFromSetup";
import { groupsDiagnoseTask } from "./tasks/groupsDiagnose";
import { setupSyncFromSheetTask } from "./tasks/setupSyncFromSheet";
import { usersSyncFieldsFromSheetTask } from "./tasks/usersSyncFieldsFromSheet";
import { usersIncompleteRegistrationTask } from "./tasks/usersIncompleteRegistration";
import { usersNotifyAkademikAccessChangedTask } from "./tasks/usersNotifyAkademikAccessChanged";
import { gearSyncAllFromSheetTask } from "./tasks/gearSyncAllFromSheet";
import { adminNotifyPendingApprovalsTask } from "./tasks/adminNotifyPendingApprovals";
import { adminApprovalWriteBackTask } from "./tasks/adminApprovalWriteBack";
import { gearNotifyReservationCancelledByAdminTask } from "./tasks/gearNotifyReservationCancelledByAdmin";
import { reconcileWorkspaceGroupsTask } from "./tasks/reconcileWorkspaceGroups";
import { eventsNotifyNewTask } from "./tasks/eventsNotifyNew";
import { eventsNotifyUpcomingTask } from "./tasks/eventsNotifyUpcoming";
import { eventsNotifyKierownikTask } from "./tasks/eventsNotifyKierownik";
import { gearNotifyDamageReportTask } from "./tasks/gearNotifyDamageReport";
import { godzinkiNotifyRejectedTask } from "./tasks/godzinkiNotifyRejected";
import { gearNotifyHalfHalfOwnerTask } from "./tasks/gearNotifyHalfHalfOwner";
import {
  kursNotifyZgloszenieTask,
  kursPromoteToMembersTask,
  kursMarkPaidTask,
  kursRemoveKursantTask,
  kursPurgeDemoTask,
} from "./tasks/kursZgloszenia";

const tasks: ServiceTask[] = [
  onUserRegisteredWelcomeTask,
  godzinkiSyncFromSheetTask,
  godzinkiWriteToSheetTask,
  godzinkiImportTransitionFromSheetTask,
  godzinkiMergeHistoricalUserTask,
  reconcileOpeningBalanceTask,
  eventsSyncFromSheetTask,
  eventsWriteToSheetTask,
  eventsSyncCalendarTask,
  basenNotifySessionCancelledTask,
  basenNotifySessionConfirmedTask,
  basenGrantInstructorRewardsTask,
  basenDecideSessionsTask,
  basenNotifyWaitlistPromotedTask,
  basenNotifyOrderTask,
  duesWriteBackTask,
  duesNotifyOrderTask,
  duesSendReminderTask,
  duesNotifySuspensionRequestTask,
  duesDailyTask,
  gearPrivateStorageTask,
  godzinkiMonthlyBalanceReviewTask,
  godzinkiArchiveSheetRowsTask,
  usersSyncRolesFromSheetTask,
  membersSyncToSheetTask,
  membersUpdateProfileInSheetTask,
  usersNotifyMinorMemberTask,
  kmRebuildUserStatsTask,
  kmRebuildRankingsTask,
  kmMergeHistoricalUserTask,
  kmRebuildMapDataTask,
  kmRebuildArchiveStatsTask,
  kursSyncFromSheetTask,
  listaEnforcePostingPolicyTask,
  usersSyncFunctionRolesFromSetupTask,
  groupsDiagnoseTask,
  setupSyncFromSheetTask,
  usersSyncFieldsFromSheetTask,
  usersIncompleteRegistrationTask,
  usersNotifyAkademikAccessChangedTask,
  gearSyncAllFromSheetTask,
  adminNotifyPendingApprovalsTask,
  adminApprovalWriteBackTask,
  gearNotifyReservationCancelledByAdminTask,
  reconcileWorkspaceGroupsTask,
  eventsNotifyNewTask,
  eventsNotifyUpcomingTask,
  eventsNotifyKierownikTask,
  gearNotifyDamageReportTask,
  godzinkiNotifyRejectedTask,
  gearNotifyHalfHalfOwnerTask,
  kursNotifyZgloszenieTask,
  kursPromoteToMembersTask,
  kursMarkPaidTask,
  kursRemoveKursantTask,
  kursPurgeDemoTask,
  blachyDailyTask,
  blachyNominacjaMailTask,
  blachyRequestAcceptanceTask,
  blachyAnnounceTask,
];

export function getTaskRegistry(): Map<string, ServiceTask> {
  const map = new Map<string, ServiceTask>();
  for (const t of tasks) {
    if (map.has(t.id)) throw new Error(`Duplicate task id: ${t.id}`);
    map.set(t.id, t);
  }
  return map;
}
