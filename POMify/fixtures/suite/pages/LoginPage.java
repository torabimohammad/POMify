package pages;

import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;

public class LoginPage {

  private final WebDriver driver;
  private final By usernameLocator = By.id("jsusername");
  private final By passwordLocator = By.id("jspassword");
  private final By saveButtonLocator = By.name("save");

  private final By alertLocator = By.id("alert");

  private By usernameField = By.id("jsusername");
  private By passwordField = By.id("jspassword");
  private By loginButton = By.name("save");

  public LoginPage(WebDriver driver) {
    this.driver = driver;
  }

  public void login(String username, String password) {
    driver.findElement(usernameLocator).sendKeys(username);
    driver.findElement(passwordLocator).sendKeys(password);
    driver.findElement(saveButtonLocator).click();
  }

  public boolean isAlertDisplayed() {
    WebDriverWait wait = new WebDriverWait(driver, 10);
    WebElement alert = wait.until(
      ExpectedConditions.visibilityOfElementLocated(alertLocator)
    );
    return alert.isDisplayed();
  }

  public String getAlertText() {
    WebDriverWait wait = new WebDriverWait(driver, 10);
    WebElement alert = wait.until(
      ExpectedConditions.visibilityOfElementLocated(alertLocator)
    );
    return alert.getText();
  }
}
