(function(root){
   function paidLeaveHours(entry){
      if(entry.entryType !== 'paid-leave') return 0;
      return Math.max(0, Number(entry.leaveHours) || 0);
   }

   // EA 26.2.1: ordinary shifts that start or finish after 19:00 and before 07:00.
   function transportAllowanceCount({ dayOffWorked, clockInMinutes, clockOutMinutes, overnight }){
      if(dayOffWorked) return 0;
      const isLateOrEarly = minutes => minutes > 19*60 || minutes < 7*60;
      return isLateOrEarly(clockInMinutes) || clockOutMinutes > 19*60 || (overnight && clockOutMinutes < 7*60) ? 1 : 0;
   }

   // EA 41.8.1: weekday loading for the whole shift. The 17.5% early start applies at Mascot only.
   function timeOfDayTier({ clockInMinutes, clockOutMinutes, overnight, mascot }){
      const endsAtMidnight = overnight && clockOutMinutes === 0;
      if(clockInMinutes < 4*60 || (overnight && !endsAtMidnight && clockOutMinutes <= 8*60)) return '22.5';
      if(mascot && clockInMinutes <= 6*60) return '17.5';
      if(clockInMinutes < 7*60 || endsAtMidnight || (!overnight && clockOutMinutes > 18*60)) return '15';
      return '0';
   }

   // EA 53.5.4: double time and a half. Good Fridays cover the life of EA 13 (to 30 June 2029).
   const GOOD_FRIDAYS = ['2026-04-03', '2027-03-26', '2028-04-14', '2029-03-30'];
   function isChristmasOrGoodFriday(date){
      return date.endsWith('-12-25') || GOOD_FRIDAYS.includes(date);
   }

   root.QPVPayRules = { paidLeaveHours, transportAllowanceCount, timeOfDayTier, isChristmasOrGoodFriday };
})(typeof globalThis !== 'undefined' ? globalThis : window);
