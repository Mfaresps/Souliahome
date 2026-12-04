// Replacement for the inline Pipeline in the souliahome-deploy Jenkins job.
pipeline {
  agent any

  options {
    disableConcurrentBuilds()
    buildDiscarder(logRotator(numToKeepStr: '15'))
  }

  parameters {
    // Emergency only: deploy an urgent fix while a test failure is being investigated. The skip is printed loudly.
    booleanParam(name: 'SKIP_TESTS', defaultValue: false, description: 'Deploy WITHOUT running the tests (emergency only)')
  }

  stages {
    stage('Update code') {
      steps {
        sh '''
          set -eu
          cd /opt/Souliahome
          git fetch --all --prune
          git reset --hard origin/main
          echo "Deploying commit:"
          git log -1 --oneline
        '''
      }
    }

    // Every test must pass before Deploy. A failure stops here and the live containers keep the previous
    // version (the code on disk is updated, nothing is rebuilt). The test databases are throw-away containers
    // with no published ports — soulia-mongodb is never touched. Details: ci/run-tests.sh.
    stage('Tests') {
      options { timeout(time: 45, unit: 'MINUTES') }
      steps {
        script {
          if (params.SKIP_TESTS) {
            echo '⚠⚠⚠ SKIP_TESTS: deploying WITHOUT running the tests ⚠⚠⚠'
          } else {
            sh '''
              set -eu
              cd /opt/Souliahome
              sh ci/run-tests.sh
            '''
          }
        }
      }
    }

    stage('Deploy') {
      steps {
        // Credentials (Jenkins ← Credentials) reach docker-compose as environment variables:
        // soulia-live-sync-token (Secret text) → LIVE_SYNC_EXPORT_TOKEN
        // soulia-smtp (Username with password: sending Gmail + App Password) → SMTP_USER / SMTP_PASS,
        // the external assistant's email. Without it every question shows «SMTP not configured».
        // soulia-paymob-api-key (Secret text) → PAYMOB_API_KEY — optional: without it Paymob is not asked
        // and paid Paymob orders stay held from confirmation (paymob/).
        script {
          def binds = [
            string(credentialsId: 'soulia-live-sync-token', variable: 'LIVE_SYNC_EXPORT_TOKEN'),
            usernamePassword(credentialsId: 'soulia-smtp', usernameVariable: 'SMTP_USER', passwordVariable: 'SMTP_PASS'),
          ]
          try {
            withCredentials([string(credentialsId: 'soulia-paymob-api-key', variable: 'PAYMOB_PROBE')]) { }
            binds << string(credentialsId: 'soulia-paymob-api-key', variable: 'PAYMOB_API_KEY')
          } catch (e) {
            echo 'Paymob API key (soulia-paymob-api-key) not set in Jenkins — Paymob payments are not checked.'
          }
          withCredentials(binds) {
            sh '''
              set -eu
              cd /opt/Souliahome
              export BUILD_NUMBER
              docker compose config --quiet
              docker compose up -d --build --no-deps backend frontend
            '''
          }
        }
      }
    }

    stage('Health check') {
      steps {
        // Readiness checks NestJS and MongoDB without attempting authentication.
        sh '''
          set -eu
          cd /opt/Souliahome
          ok=0
          for i in $(seq 1 60); do
            fe=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
              http://127.0.0.1:8082/ || true)
            api=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
              http://127.0.0.1:8082/api/health || true)
            if [ "$fe" = "200" ] && [ "$api" = "200" ]; then
              docker exec soulia-backend node scripts/check-shopify-webhook.cjs
              echo "Souliahome healthy (frontend=$fe readiness=$api)"
              ok=1
              break
            fi
            sleep 2
          done
          if [ "$ok" != "1" ]; then
            echo "HEALTH CHECK FAILED (frontend=$fe readiness=$api)"
            docker compose ps || true
            docker inspect -f '{{.RestartCount}} restarts' soulia-backend || true
            docker logs --tail 80 soulia-backend || true
            docker logs --tail 40 soulia-frontend || true
            exit 1
          fi
        '''
      }
    }

    stage('Notify live release') {
      steps {
        // Runs only after the live API is ready. The helper checks the exact
        // deployed version and deduplicates announcements if this stage retries.
        retry(2) {
          sh '''
            set -eu
            docker exec soulia-backend node scripts/notify-release.cjs "$BUILD_NUMBER"
          '''
        }
      }
    }
  }
}
