;; Validate useful built-in namespaces without downloading JVM dependencies.
(require '[babashka.fs :as fs]
         '[cheshire.core :as json]
         '[clojure.core.async :as async]
         '[clojure.data.csv :as csv])

(let [order {:order-id "OMA-001" :total-cents 2500}
      channel (async/chan 1)]
  (assert (= order (json/parse-string (json/generate-string order) true)))
  (assert (= [["order_id" "total_cents"] ["OMA-001" "2500"]]
             (csv/read-csv "order_id,total_cents\nOMA-001,2500\n")))
  (async/>!! channel order)
  (assert (= order (async/<!! channel)))
  (async/close! channel))

(let [directory (fs/create-temp-dir {:prefix "oma-bb-"})
      file (fs/path directory "order.edn")]
  (try
    (spit (str file) "{:order-id \"OMA-001\"}")
    (assert (fs/exists? file))
    (assert (= "{:order-id \"OMA-001\"}" (slurp (str file))))
    (finally (fs/delete-tree directory))))

(println "OMA Babashka smoke passed: JSON, CSV, core.async and filesystem")
