(function(root){
   function addDays(dateStr, days){
      const date = new Date(dateStr + 'T00:00:00');
      date.setDate(date.getDate() + days);
      const pad = n => n.toString().padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
   }

   function rangeForPeriodEnd(periodEnd){
      return { start: addDays(periodEnd, -13), end: periodEnd };
   }

   root.QPVPayCycle = { rangeForPeriodEnd };
})(typeof globalThis !== 'undefined' ? globalThis : window);
